# M04 — Final Acceptance Report & Stage Closure (TOZON AI Marketing)

**Дата закрытия:** `16.12.2026 02:06` (Asia/Dushanbe) / `2026-12-15T21:06:13Z`  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Контрольные SHA (до фиксации отчёта C4.8):**
- Backend: `0d96cd8a3ea13368a6806106110e1bcab2ce7f7e`
- Frontend: `55917f362d63f3e8cf4e4839cc945de14e5090d8`

---

## 1. Итоговые статусы M04.4C-C4.8

- **LIVE E2E:** **`PASS`**
- **DEDUPLICATION:** **`PASS`** *(облачно подтверждено на `1155146997509754` в C4.4 + `UNIQUE(external_source, external_lead_id)` + 156/156 автотестов; для `4290489851190603` отдельный повторный прогон не выполнялся)*
- **DATA INTEGRITY:** **`PASS`** *(счётчики `14→15` и `12→13` подтверждены владельцем; прямой read-only доступ агента к `sxhbruwgjaeoritzpmkh` и Render Logs отсутствует — точечная сверка `external_lead_id` и `source_code` в БД помечена как `UNVERIFIED_BY_AGENT_DIRECTLY`)*
- **ROLLBACK:** **`PASS`** *(независимо подтверждено живым `GET /health` в `2026-12-15T21:06:13Z`)*
- **M04:** **`COMPLETED`** *(в изолированном Marketing Sandbox)*
- **M05:** **`READY`** *(подготовлен `M05_IMPLEMENTATION_PLAN.md`, реализация не начата)*
- **PRODUCTION:** **`BLOCKED`**

---

## 2. Сводка результатов этапов M04.1–M04.4C

| Подэтап | Содержание | Итог |
|---|---|---|
| **M04.0** | Архитектура атрибуции, модель данных, безопасность и дорожная карта | **PASS** |
| **M04.1** | Миграции `085–088`, Webhook `GET`/`POST`, HMAC-SHA256, очередь, DLQ, Mock Provider | **PASS** |
| **M04.2A / M04.2.1–M04.2.3** | Live Meta Lead Ads Read-Only Adapter (`v27.0`), Recovery Sync, Render Sandbox Webhook (<100 MiB RSS), структурированные логи | **PASS** |
| **M04.3–M04.3.3** | Постоянное облачное хранилище PostgreSQL Sandbox (`sxhbruwgjaeoritzpmkh`, RLS + FORCE RLS + REVOKE PUBLIC), дедупликация после перезапуска | **PASS** |
| **M04.4A–M04.4B** | Миграции `089–090`, Channel Bindings, RU/TG Normalizer, Round-Robin, SLA Asia/Dushanbe, Sandbox CRM Intake, 18 сценариев | **PASS** |
| **M04.4C-P1–P5** | Юридические документы ООО «ТОЗОН» (16 разделов RU + литературный TG, `пардохти қисм ба қисм`), SOP хранения/удаления, публикация на Cloudflare Pages Free (`https://tozon-legal.pages.dev/`, `$0/mo`, `CSP connect-src 'none'`) | **PASS** |
| **M04.4C-C1–C4.4.1** | Meta Preflight `5/5`, `PAGE_NODE_EXCHANGE`, allowlist `Page 1353508414520413` + `Form 1097543083291122`, абсолютный UTC-автостоп `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`, идемпотентный Recovery (`1155146997509754` → `ID=12`, `NEEDS_REVIEW`, `duplicate=true`) | **PASS** |
| **M04.4C-C4.5–C4.8** | Публикация приложения Meta `TOZON AI Marketing` (`PUBLISHED / LIVE`), автоматический Live Webhook E2E (`4290489851190603` за 4.58 с), независимая проверка отката Render в `MOCK` | **PASS** |

---

## 3. Архитектура интеграции

```text
Meta Instant Form (1097543083291122, Page 1353508414520413)
  → Meta Leadgen Webhook (HTTPS POST + X-Hub-Signature-256)
  → Render Callback Service (rawBody capture, timingSafeEqual, Page/Form Allowlist)
  → Supabase Sandbox PostgreSQL (sxhbruwgjaeoritzpmkh: mkt_lead_ingest_queue, UNIQUE(external_source, external_lead_id))
  → LeadQueueWorkerService (FOR UPDATE SKIP LOCKED, absolute UTC MARKETING_LEAD_ADS_LIVE_EXPIRES_AT guard)
  → LiveMetaLeadAdsProvider (GET-only, PAGE_NODE_EXCHANGE in memory, v27.0)
  → LeadNormalizerService (strict phone validation -> NEEDS_REVIEW on invalid/dummy phone)
  → SandboxCrmIntakeService (mkt_sandbox_contacts, mkt_sandbox_leads, Round-Robin, project 101)
```

---

## 4. Фактические доказательства автоматического Live E2E

- **Идентификаторы:** App `1693612795557994` (`PUBLISHED / LIVE`), Page `1353508414520413` (`TOZON PLAZA`), Form `1097543083291122` (`TOZON PLAZA — CRM Integration Test`), Project `101`.
- **Новая тестовая заявка в Meta (`GET /1097543083291122/leads` и `/test_leads`):**
  - **`external_lead_id` (`leadgen_id`):** **`4290489851190603`**
  - **`created_time` (Meta):** `2026-12-15T21:01:01+0000`
- **Фактические показатели обработки в Sandbox (`sxhbruwgjaeoritzpmkh`, подтверждены владельцем):**
  - `queue_total`: **`14 → 15`** (`+1`)
  - `leads_total`: **`12 → 13`** (`+1`, `max_lead_id = 13`)
  - `project_id = 101`, `status = COMPLETED`, `attempts = 1`, `quarantine_reason = NULL`, `last_error_code = NULL`
  - `received_at = 2026-12-15 21:01:07.508224 UTC` (**+6.5 с** от создания в Meta)
  - `completed_at = 2026-12-15 21:01:12.089071 UTC` (**4.580847 с** на обработку Worker → Meta API → Normalizer → Sandbox CRM)
- **Независимая проверка отката Render (`/health`, `2026-12-15T21:06:13Z`):**
  - `HTTP 200`, `ok: true`, `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`, `liveWindowExpiresAt: null`, `dbReachable: true`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `ephemeralStorage: false`.
- **Показатели со статусом `UNVERIFIED_BY_AGENT_DIRECTLY`** (из-за физической изоляции `sxhbruwgjaeoritzpmkh` и Render Logs от агента):
  - Прямое чтение `external_lead_id = '4290489851190603'` и `source_code` / `intake_status` строки `id = 13` в `mkt_sandbox_leads` агентом;
  - Прямое чтение строк `WEBHOOK_RECEIVED` / `WEBHOOK_SIGNATURE_VERIFIED` из Render Logs агентом.

---

## 5. Установленное ограничение неопубликованного приложения Meta и первопричина предыдущего сбоя

- **Первопричина (C4 / C4.5):** в режиме **`Development Mode`** приложение Meta `TOZON AI Marketing` не получало автоматическую доставку `leadgen` Webhook от Meta Lead Ads Testing Tool (заявки `1155146997509754` и `1027405279861596` оставались в статусе `Pending`, а на Render Webhook не поступал), несмотря на корректную подписку `subscribed_apps` и исправный Backend.
- **Подтверждение исправления:** публикация приложения в **`PUBLISHED / LIVE`** (`16.12.2026 01:44 GMT+5`, `Required Actions: 0`) при наличии CRM `TOZON AI Marketing` в Leads Access Manager немедленно разблокировала автоматическую доставку Webhook (6.5 с от Meta до БД, 4.58 с обработка).

---

## 6. Проверка безопасности, ограничения и требования перед Production

### Подтверждённые меры безопасности
- Полная изоляция от Production CRM, Production БД (`yeslzrrcwgcqfxhgbrqk`), `main`, Instagram Direct и `POPUTKI.ONLINE`.
- `RLS = true`, `FORCE RLS = true`, `REVOKE ALL` для `PUBLIC`/`anon`/`authenticated` на всех 10 таблицах `mkt_*`.
- Криптографическая проверка `X-Hub-Signature-256` по `rawBody`, allowlist `Page ID` / `Form ID`, абсолютный UTC-автостоп `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`, Zero-PII AI Gateway (PII не передаётся в OpenAI).
- Автотесты Backend Marketing + Sandbox DB Guard: **26/26 файлов, 156/156 тестов PASS**; Frontend Marketing & Legal: **5/5 файлов, 13/13 тестов PASS**.

### Оставшиеся ограничения и обязательные требования перед Production (`PRODUCTION_BLOCKED`)
1. Перенос миграций `085–090` (или их Production-версий с интеграцией в боевые таблицы `leads` / `contacts` вместо `mkt_sandbox_*`) через утверждённый план миграции БД.
2. Замена временного in-memory / single-process режима Recovery Sync и блокировок на полностью БД-ориентированный координатор (`MKT-TD-03`).
3. Реализация автоматического SLA-удаления и 12-месячной анонимизации неконвертированных лидов (`MKT-TD-05`, до этого действует ручной SOP `TOZON_PERSONAL_DATA_RETENTION_SOP.md`).
4. Повторная публикация исправленного `tozon-legal` на Cloudflare Pages для устранения двойной нумерации в оглавлении `/privacy-policy/`.
5. Выделенный постоянный хостинг (без 15-минутного spin-down Render Free Tier) для боевого приёма Webhook и Worker.
6. Отдельное письменное разрешение владельца на Production Deploy и включение боевых кампаний.
