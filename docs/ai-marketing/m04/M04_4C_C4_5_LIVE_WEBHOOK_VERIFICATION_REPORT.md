# M04.4C-C4.5 — Final Live Webhook Verification Report (Preflight & Readiness)

**Дата проверки:** `16.12.2026 00:41` (Asia/Dushanbe) / `2026-12-15T19:41:18Z`  
**Ветка:** `feat/ai-marketing`  
**Базовый Backend SHA:** `95c5478aacf1a54369274e5dac39e1b57e6c33cb`  
**Итоговый статус подготовительной фазы:** **`READY_FOR_LIVE_E2E`** *(Live Worker НЕ включён, новая заявка НЕ создавалась; ожидается отдельное разрешение владельца. `PRODUCTION_BLOCKED` сохраняется.)*

---

## 1. Результаты обязательных предварительных проверок

| № | Проверка | Фактический результат (`2026-12-15T19:41:18Z`) | Статус |
|---|---|---|---|
| 1 | Актуальный Render `/health` | `HTTP 200`, `ok: true`, `provider: "MOCK_META_LEAD_ADS_PROVIDER"`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`, `liveWindowExpiresAt: null`, `sandboxCrmIntakeEnabled: true`, `dbReachable: true` (`aws-1-eu-central-1.pooler.supabase.com:6543`) | **PASS** |
| 2 | Абсолютный UTC-автостоп (`MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`) | Развёрнут на Render (`8d51176` / `95c5478`), подтверждён автотестами (`4/4` PASS), не продлевается при рестарте/cold start/`/health` | **PASS** |
| 3 | Подписка приложения на `leadgen` | `GET /v27.0/1353508414520413/subscribed_apps` → `leadgenSubscribed: true` (`App ID 1693612795557994`) | **PASS** |
| 4 | Разрешение «Лиды» и `leadgen_tos_accepted` | `leadgenTosAccepted: true`; `GET /1097543083291122/leads` → `ok: true`, `count: 1`, `leadIds: ["1155146997509754"]` | **PASS** |
| 5 | Соответствие Page / Form / Project | `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, активная привязка `Org=1, Project=101` подтверждена в C4.4 (`REUSED_EXISTING_BINDING`) | **PASS** |
| 6 | Уточнение расхождения System User ID | **`61597344994611`** = глобальный **Business System User ID** в Meta Business Settings UI; **`122099482047578166`** = **App-Scoped User ID (ASID)** того же самого системного пользователя `TozonMarketing` в контексте App `1693612795557994` (возвращается в `GET /v27.0/me?fields=id,name`). Это один и тот же системный пользователь, расхождения аккаунтов нет | **VERIFIED** |

---

## 2. Безопасные SQL-запросы (строго по фактической схеме `086` и `090`)

### 2.1. Фиксация исходного baseline (12 существующих лидов до старта C4.5)
Выполнить в **Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) → SQL Editor** перед включением Live-окна:

```sql
SELECT id, project_id, source_code, stage, intake_status, first_external_lead_id, received_at
FROM public.mkt_sandbox_leads
ORDER BY id ASC;
```

*(Ожидается ровно **12 строк**, включая `id = 12` с `first_external_lead_id = '1155146997509754'`.)*

### 2.2. Проверка результата после автоматической доставки новой заявки (ожидается 13-й лид)

```sql
-- 1. Проверка автоматической записи в очередь mkt_lead_ingest_queue
SELECT id, external_source, external_lead_id, meta_page_id, meta_form_id, project_id,
       status, attempts, last_error_code, received_at, completed_at
FROM public.mkt_lead_ingest_queue
ORDER BY received_at DESC
LIMIT 5;

-- 2. Проверка создания нового лида и сохранности всех 12 прежних лидов
SELECT COUNT(*)::int AS total_sandbox_leads,
       MIN(id)::int AS min_id,
       MAX(id)::int AS max_id
FROM public.mkt_sandbox_leads;

SELECT id, project_id, source_code, stage, intake_status, review_reason,
       first_external_lead_id, last_external_lead_id, first_page_id, first_form_id,
       assigned_manager_id, touchpoint_count, received_at
FROM public.mkt_sandbox_leads
ORDER BY id DESC
LIMIT 3;
```

---

## 3. Пошаговый сценарий контролируемого Live E2E (ТОЛЬКО после отдельного разрешения владельца)

1. **Зафиксировать исходные 12 лидов** (SQL из п. 2.1).
2. **Временно включить Live Worker на Render (ровно 15 минут с абсолютным UTC-дедлайном):**
   - В Render Dashboard → `tozon-marketing-webhook-sandbox` → **Environment**:
     - `MARKETING_LEAD_ADS_ENABLED=true`
     - `MARKETING_LEAD_ADS_PROVIDER=live`
     - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`
     - `MARKETING_LEAD_ADS_WORKER_ENABLED=true`
     - `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT=<текущее UTC + 15 минут в ISO, например 2026-12-15T20:15:00Z>`
     - `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`
     - `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122`
     - `META_LEAD_ADS_PAGE_TOKEN=<SYSTEM_USER Token>`
   - Нажать **Save Changes** и убедиться по `GET /health`: `isMock: false`, `workerActive: true`, `liveWindowStatus: "ACTIVE"`, `liveWindowExpiresAt: "<ISO_UTC>"`.
3. **Создать ровно 1 новую синтетическую заявку в Meta Lead Ads Testing Tool (`https://developers.facebook.com/tools/lead-ads-testing/`):**
   - Выбрать Page `TOZON PLAZA` (`1353508414520413`) и Form `TOZON PLAZA — CRM Integration Test` (`1097543083291122`).
   - **ВАЖНОЕ ПРАВИЛО:** Meta Lead Ads Testing Tool обычно разрешает хранить только 1 активный тестовый лид на форму. **Если Meta потребует удалить предыдущую тестовую заявку `1155146997509754` перед созданием новой — остановиться и запросить отдельное разрешение владельца на удаление `1155146997509754` на стороне Meta** *(запись `ID=12` в `mkt_sandbox_leads` при этом НЕ удаляется)*.
   - После создания новой заявки нажать **Track Status** и зафиксировать новый `leadgen_id`.
4. **Проверить автоматическую цепочку (без ручного Recovery!):**
   - **Render Logs:** `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` → `WORKER_JOB_PROCESSED` (`outcome: "COMPLETED"`).
   - **SQL (п. 2.2):** новая запись в `mkt_lead_ingest_queue` (`status='COMPLETED'`), новая запись **`ID=13`** в `mkt_sandbox_leads` (`total_sandbox_leads = 13`, все 12 прежних лидов сохранены).
5. **Проверить дедупликацию** (повторный `enqueue` / `Track Status` или dry-run/replay того же нового `leadgen_id` — `duplicate: true`, `total_sandbox_leads` остаётся `13`).
6. **Обязательный немедленный откат Render в MOCK:**
   - Вернуть `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, **удалить** `META_LEAD_ADS_PAGE_TOKEN` и `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`.
   - Подтвердить живым `GET /health`: `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`.
