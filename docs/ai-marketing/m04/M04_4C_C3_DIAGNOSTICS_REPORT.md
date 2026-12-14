# M04.4C-C3 — Meta Lead Ads Integration Diagnostics Report

**Дата диагностики:** `15.12.2026 03:40` (Asia/Dushanbe) / `2026-12-14T22:40Z`  
**Ветка:** `feat/ai-marketing`  
**Контрольные SHA:**
- Backend: `ce954546cf609be4b5a2f05f7655388d08d82e94`
- Frontend: `55917f362d63f3e8cf4e4839cc945de14e5090d8`

**Итоговый статус:** **`READY_FOR_E2E_TEST`**

---

## 1. Причина ошибки `OAuthException #190` в Graph API Explorer

- **Симптом:** `OAuthException #190: This method must be called with a Page Access Token` при вызове `GET /1353508414520413/leadgen_forms` в Graph API Explorer.
- **Фактическая причина:** В Graph API Explorer в переключателе «User or Page» остался активен **User Access Token** (подтверждено ответом `GET /me?fields=id,name`). Endpoint `/{page_id}/leadgen_forms` в Meta Graph API требует именно **Page Access Token**.
- **Подтверждение исправности серверного механизма:** Серверный токен системного пользователя `TozonMarketing` (`META_ACCESS_TOKEN` в `.env.marketing.local`) успешно проходит обмен `PAGE_NODE_EXCHANGE` (`GET /1353508414520413?fields=id,name,access_token`) в памяти, получает Page Access Token для `TOZON PLAZA` и без ошибок читает `leadgen_forms` и `subscribed_apps`. Новые токены не требуются.

---

## 2. Матрица фактических read-only проверок (Graph API `v27.0`)

Все запросы выполнены строго методом **`GET`** без мутаций (без `POST`/`DELETE`), без раскрытия токенов и секретов и без чтения персональных данных клиентов.

| № | Проверка | Endpoint / Метод | Фактический результат API | Статус |
|---|---|---|---|---|
| 1 | Серверный токен системного пользователя | `GET /v27.0/me?fields=id,name` | `id: "122099482047578166"`, `name: "TozonMarketing"` (фактический тип: **System User Token**) | **PASS** |
| 2 | Принадлежность к приложению | `GET /v27.0/app?fields=id,name` | `id: "1693612795557994"`, `name: "TOZON AI Marketing"` | **PASS** |
| 3 | Фактические разрешения токена | `GET /v27.0/me/permissions` | `pages_show_list`, `ads_read`, `leads_retrieval`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads`, `public_profile` — все `granted`; `ads_management` отсутствует | **PASS** |
| 4 | Обмен `PAGE_NODE_EXCHANGE` | `GET /v27.0/1353508414520413?fields=id,name,access_token` | `id: "1353508414520413"`, `name: "TOZON PLAZA"`, `hasPageAccessToken: true` (обмен в памяти, токен не сохранён и не выведен) | **PASS** |
| 5 | Проверка доступа через `/me/accounts` | `GET /v27.0/me/accounts?fields=id,name` | `count: 1` → `[{ id: "1353508414520413", name: "TOZON PLAZA" }]` | **PASS** |
| 6 | Идентичность страницы с Page Access Token | `GET /v27.0/me?fields=id,name` (с Page Token) | `id: "1353508414520413"`, `name: "TOZON PLAZA"` (фактический тип: **Page Access Token**) | **PASS** |
| 7 | Обнаружение тестовой формы | `GET /v27.0/1353508414520413/leadgen_forms?fields=id,name,status,...` | Найдена 1 форма: **`id: "1097543083291122"`**, `name: "TOZON PLAZA — CRM Integration Test"`, `status: "ACTIVE"`, `locale: "en_US"`, `privacy_policy_url: "https://tozon-legal.pages.dev/privacy-policy/"`, поля: `email (EMAIL)`, `full_name (FULL_NAME)`, `phone_number (PHONE)` | **PASS** |
| 8 | Существующая подписка `leadgen` (GET-only) | `GET /v27.0/1353508414520413/subscribed_apps` | `apps: [{ id: "1693612795557994", name: "TOZON AI Marketing", subscribed_fields: ["leadgen"] }]`, `targetAppSubscribed: true` | **PASS** |
| 9 | Read-only проверка Leadgen TOS / Leads Access | `GET /v27.0/1353508414520413?fields=id,name,leadgen_tos_accepted` | `leadgen_tos_accepted: false` *(см. примечание в разделе 4)* | **WARN** |
| 10 | Состояние Render Sandbox Webhook & DB | `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` | `HTTP 200`, `ok: true`, `dbReachable: true`, `provider: "LIVE_META_LEAD_ADS_PROVIDER"`, `isMock: false`, `webhookEnabled: true`, `workerEnabled: true`, `workerActive: true`, `hasPageToken: true`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, `sandboxCrmIntakeEnabled: true`, `dbHost: "aws-1-eu-central-1.pooler.supabase.com"`, `dbPort: 6543` | **PASS** |

---

## 3. Состояние Sandbox Webhook, Worker и изоляции тестовой CRM

Фактический ответ `GET https://tozon-marketing-webhook-sandbox.onrender.com/health`:

- **Режим:** `LIVE_META_LEAD_ADS_PROVIDER` (`isMock: false`), `apiVersion: v27.0`.
- **Webhook:** `webhookEnabled: true`, криптографическая проверка `X-Hub-Signature-256` активна.
- **Allowlist:** жёстко ограничен только целевой страницей `1353508414520413` и тестовой формой `1097543083291122`.
- **Live Worker:** `workerEnabled: true`, `workerActive: true`, `hasPageToken: true`, серверный автостоп настроен на `liveWindowMinutes: 30` (истекает автоматически в `2026-12-14T23:09:55.671Z` / **`15.12.2026 04:09:55` Asia/Dushanbe**).
- **Изоляция БД:** `PERSISTENT_POSTGRES_SANDBOX` (`aws-1-eu-central-1.pooler.supabase.com:6543`, проект `sxhbruwgjaeoritzpmkh`). Production БД (`yeslzrrcwgcqfxhgbrqk`), Production CRM, `main`, Instagram Direct и `POPUTKI.ONLINE` не затронуты.

---

## 4. Выявленные замечания и необходимые действия владельца

1. **`leadgen_tos_accepted: false` на странице `TOZON PLAZA` (`1353508414520413`):**
   - Для создания тестового лида в Meta Lead Ads Testing Tool и особенно для последующего боевого приёма лидов рекомендуется убедиться, что для страницы `TOZON PLAZA` приняты **Meta Lead Ads Terms of Service** (`https://www.facebook.com/ads/leadgen/tos`), и в **Business Settings → Integrations → Leads Access** приложению `TOZON AI Marketing` (`1693612795557994`) / системному пользователю `TozonMarketing` (`61597344994611`) выдан доступ к лидам страницы.
   - Если Meta Lead Ads Testing Tool при отправке тестового лида выдаст ошибку доступа/TOS, именно этот шаг устранит её за 1 минуту.
2. **Таймер 30-минутного окна Render Sandbox:**
   - Текущее Live-окно Render автоматически закроется в **`04:09:55` (Asia/Dushanbe)**. Если тестовая заявка будет отправлена до `04:09:55`, Live Worker обработает её немедленно; если позже — понадобится перезапуск/откат Render в соответствии с `M04_4C_C4_ROLLBACK_PLAN.md`.

---

## 5. План сквозного тестирования (E2E)

Цепочка: **Meta Test Lead → Webhook → Lead Retrieval → Sandbox CRM → Attribution → Deduplication**

1. **Meta Test Lead:** в `https://developers.facebook.com/tools/lead-ads-testing/` выбрать Page `TOZON PLAZA` (`1353508414520413`) и Form `TOZON PLAZA — CRM Integration Test` (`1097543083291122`), создать ровно **1 синтетическую заявку** (без реальных ПДн) и зафиксировать `leadgen_id`.
2. **Webhook:** подтвердить в Render Logs события `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` (`queue_status: "RECEIVED"`, `page_id: "1353508414520413"`, `form_id: "1097543083291122"`, `HTTP 200`).
3. **Lead Retrieval:** подтвердить событие `WORKER_JOB_PROCESSED` (`outcome: "COMPLETED"`, обмен `SYSTEM_USER` → Page Token в памяти, `GET /v27.0/{leadgen_id}`, нормализация полей `full_name`, `email`, `phone_number`; при синтетическом невалидном телефоне — корректный статус `NEEDS_REVIEW` без ослабления валидации).
4. **Sandbox CRM & Attribution:** проверить в Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) создание ровно 1 записи в `mkt_sandbox_leads` / `mkt_sandbox_contacts` / `mkt_sandbox_lead_touchpoints` с источником `META_LEAD_ADS` и привязкой к проекту `TOZON PLAZA`.
5. **Deduplication:** выполнить повторную доставку / проверку того же `leadgen_id` (без создания второго лида в Meta) → подтвердить `LEAD_EVENT_DUPLICATE` (`duplicates: 1`) и отсутствие дубликата в `mkt_sandbox_leads`.
6. **Откат:** после проверки вернуть Render в `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN` и подтвердить `/health`.
