# M04.4C-C3 — Отчёт о готовности сквозного тестирования (E2E Readiness)

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Целевой контур:** Marketing Sandbox (`tozon-marketing-webhook-sandbox` на Render + Supabase Sandbox `sxhbruwgjaeoritzpmkh`)  
**Изоляция:** Production CRM, Production БД (`yeslzrrcwgcqfxhgbrqk`), `main`, Instagram Direct и `POPUTKI.ONLINE` полностью изолированы.

---

## 1. Фактическая конфигурация Render Callback Service (`/health`)

Запрос `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` (`15.12.2026`):

```json
{
  "ok": true,
  "service": "tozon-marketing-webhook-sandbox",
  "provider": "MOCK_META_LEAD_ADS_PROVIDER",
  "isMock": true,
  "webhookEnabled": true,
  "workerEnabled": false,
  "sandboxCrmIntakeEnabled": true,
  "apiVersion": "v27.0",
  "dbMode": "PERSISTENT_POSTGRES_SANDBOX",
  "ephemeralStorage": false,
  "dbReachable": true,
  "dbHost": "aws-1-eu-central-1.pooler.supabase.com",
  "dbPort": 6543
}
```

- **Live Worker:** **ВЫКЛЮЧЕН (`workerEnabled: false`)** — не будет включаться до отдельного разрешения владельца.
- **Провайдер:** сейчас `MOCK_META_LEAD_ADS_PROVIDER` (`isMock: true`) — переключение на `live` выполняется только после получения фактического `Form ID` и разрешения владельца.
- **Постоянное хранилище Sandbox:** подключено (`dbReachable: true`, `ephemeralStorage: false`, порт `6543`).

---

## 2. Проверка готовности сквозной цепочки

| Звено цепочки | Реализация в Marketing Sandbox | Статус |
|---|---|---|
| 1. Meta Instant Form | Активная форма `TOZON PLAZA — CRM Integration Test` (`15.12.2026`) | Создана (Form ID ожидает TTY Preflight) |
| 2. Meta Webhook (`POST /api/marketing/lead-ads/webhook`) | `leadWebhook.service.js` + `webhookSandboxServer.js` (raw body до JSON-парсера) | **READY** |
| 3. Проверка подписи `X-Hub-Signature-256` | `verifyMetaSignature256` (HMAC-SHA256 + `crypto.timingSafeEqual`, fail-closed) | **VERIFIED** |
| 4. Ограничение по разрешённым Page ID / Form ID | `mkt_lead_channel_bindings` + новый defense-in-depth allowlist `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS` / `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS` (`ALLOWLIST_PAGE_DENIED` / `ALLOWLIST_FORM_DENIED` → `QUARANTINED`) | **VERIFIED** |
| 5. Получение данных лида (`GET /v27.0/{leadgen_id}`) | `LiveMetaLeadAdsProvider.getLeadById` (GET-only, классификация 11 кодов ошибок, retry/DLQ) | **READY (Mock/Local verified)** |
| 6. Нормализация RU / TG и телефона (`+992...`) | `leadNormalizer.service.js` | **VERIFIED** |
| 7. Дедупликация (`leadgen_id` + телефон в проекте) | `UNIQUE(external_lead_id)` в `mkt_lead_ingest_queue` + `SandboxCrmIntakeService` | **VERIFIED** |
| 8. Привязка к `TOZON PLAZA` | Строго через серверный `mkt_lead_channel_bindings` (внешний `project_id` игнорируется) | **VERIFIED** |
| 9. Запись в Sandbox CRM и отображение | `mkt_sandbox_contacts`, `mkt_sandbox_leads`, `mkt_sandbox_lead_touchpoints` (изолированная БД `sxhbruwgjaeoritzpmkh`, RLS + FORCE RLS) | **VERIFIED** |
| 10. Sandbox DB Guard | `m03_4_sandboxDbGuard.test.js` (4/4 PASS) + `postgresSandboxClient.js` fail-closed guard | **VERIFIED** |

---

## 3. Матрица 10 обязательных сценариев тестирования M04.4C-C3

| № | Сценарий | Автотест (PGlite / Local Mock Graph v27.0) | Живой прогон в Sandbox (следующий согласованный шаг) |
|---|---|---|---|
| 1 | Получение одной синтетической тестовой заявки | **PASS** (`m04_4c_livePreflightAndE2ePrep.test.js #3`) | Meta Lead Ads Testing Tool (1 синтетический лид) |
| 2 | Проверка обязательных полей (имя, телефон, ответы формы) | **PASS** (`m04_4_e2eLeadProcessing.test.js #3`) | Проверка полей `mkt_sandbox_leads` |
| 3 | Проверка нормализации телефона (`+992XXXXXXXXX`) | **PASS** (`+992927004455`) | Проверка `phone_e164` в `mkt_sandbox_contacts` |
| 4 | Определение источника Meta Lead Ads | **PASS** (`external_source = 'META_LEAD_ADS'`) | Проверка `source` / `external_source` |
| 5 | Привязка к `TOZON PLAZA` | **PASS** (через `mkt_lead_channel_bindings`) | Проверка `project_id` и `meta_page_id=1353508414520413` |
| 6 | Повторное получение одного события без дубликата | **PASS** (`LEAD_EVENT_DUPLICATE`, 1 запись в БД) | Повторная доставка / Recovery Sync dedup |
| 7 | Отклонение недействительной подписи | **PASS** (`401` missing / `403` invalid) | Контрольный POST с битой подписью → `403` |
| 8 | Отклонение неизвестной формы | **PASS** (`ALLOWLIST_FORM_DENIED` → `QUARANTINED`, тест #5) | Контрольный POST с чужим `form_id` → `QUARANTINED` |
| 9 | Обработка временной ошибки Meta API | **PASS** (`m04_4b_full18Scenarios.test.js` retry → backoff → DLQ) | Проверка retryable-классификации без потери события |
| 10 | Проверка отсутствия записи в Production БД | **PASS** (`m03_4_sandboxDbGuard.test.js` 4/4 PASS) | Проверка, что `yeslzrrcwgcqfxhgbrqk` не указан ни в одном env Render |

---

## 4. Замечание по готовности перед живым C3-тестом

Для перехода к живому E2E-тесту в Sandbox остаётся **единственный блокер**, требующий действия владельца:
1. Выполнить `node scripts/runM044cPreflight.mjs --page-id=1353508414520413` в интерактивном терминале, чтобы получить фактический `Form ID` и `questions` формы `TOZON PLAZA — CRM Integration Test`.
2. Выдать явное разрешение на обновление Render Environment (включение `MARKETING_LEAD_ADS_PROVIDER=live`, `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`, `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=<FORM_ID>` и временное включение `MARKETING_LEAD_ADS_WORKER_ENABLED=true` исключительно на время контрольного прогона).
