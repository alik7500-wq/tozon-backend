# M04.4C-C4.7 — Final Live Webhook E2E Report

**Дата preflight:** `16.12.2026 01:46` (Asia/Dushanbe) / `2026-12-15T20:46:28Z`  
**Ветка:** `feat/ai-marketing`  
**Статус подготовительной фазы:** **`READY`** *(Live-окно ещё не активировано, тестовый лид не создавался; `PRODUCTION_BLOCKED` сохраняется.)*

---

## 1. Результаты подготовительных проверок (Preflight)

| Проверка | Фактический результат (`2026-12-15T20:46:28Z`) | Статус |
|---|---|---|
| Публикация приложения Meta (`1693612795557994`) | `App Mode: PUBLISHED / LIVE` (`16.12.2026 01:44 GMT+5`, `Required Actions: 0`), CRM `TOZON AI Marketing` отображается в Leads Access Manager | **PASS** |
| Read-only Meta Preflight (`v27.0`) | 7 разрешений `granted`, `pageNodeOk: true` (`1353508414520413`), `leadgenSubscribed: true`, `leadgenTosAccepted: true`, форма `1097543083291122` (`ACTIVE`, `leads_count: 1`, текущий тест-лид `1027405279861596`) | **PASS** |
| Render Sandbox `/health` | `HTTP 200`, `ok: true`, `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, `sandboxCrmIntakeEnabled: true`, `dbReachable: true` (`aws-1-eu-central-1.pooler.supabase.com:6543`) | **PASS** |
| Исходное состояние Sandbox БД (`sxhbruwgjaeoritzpmkh`) | Известный baseline: `mkt_sandbox_leads = 12` (включая `ID=12` / `1155146997509754`); `mkt_lead_ingest_queue`: последняя запись `1155146997509754` (`COMPLETED`, `attempts=1`). Подтверждается SQL-запросом владельца до старта окна | **READY** |

---

## 2. Точные инструкции для владельца (2 шага — НЕ создавать лид до подтверждения `/health`!)

### Шаг 1. Проверить Leads Access Manager + зафиксировать SQL baseline + активировать 15-минутное Live-окно Render
1. В **Meta Business Settings → Integrations → Leads Access** убедиться, что CRM `TOZON AI Marketing` (`1693612795557994`) привязана именно к странице **`TOZON PLAZA` (`Page ID = 1353508414520413`)**.
2. В **Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) → SQL Editor** зафиксировать исходные счётчики:
   ```sql
   SELECT COUNT(*)::int AS queue_total FROM public.mkt_lead_ingest_queue;
   SELECT COUNT(*)::int AS leads_total, MAX(id)::int AS max_lead_id FROM public.mkt_sandbox_leads;
   ```
3. В **Render Dashboard → `tozon-marketing-webhook-sandbox` → Environment** установить:
   ```text
   MARKETING_LEAD_ADS_ENABLED=true
   MARKETING_LEAD_ADS_PROVIDER=live
   MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true
   MARKETING_LEAD_ADS_WORKER_ENABLED=true
   MARKETING_LEAD_ADS_LIVE_EXPIRES_AT=<текущее UTC + 15 минут, например 2026-12-15T21:05:00Z>
   MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413
   MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122
   META_LEAD_ADS_PAGE_TOKEN=<ваш SYSTEM_USER Token>
   ```
   Нажать **Save Changes**, дождаться **Live** и написать мне **«Live-окно активно»** *(тестовый лид пока НЕ создавать — я сначала сам проверю живой `/health`!)*.

### Шаг 2. Создание 1 новой тестовой заявки и откат (после моего подтверждения `/health`)
1. В `https://developers.facebook.com/tools/lead-ads-testing/` выбрать Page `1353508414520413` и Form `1097543083291122`, удалить старый тест-лид `1027405279861596` (`Delete Lead`), нажать **Create Lead**, затем через 5–10 секунд нажать **Track Status**.
2. Проверить **Render Logs** (`WEBHOOK_RECEIVED`, `WEBHOOK_SIGNATURE_VERIFIED`, `LEAD_EVENT_ENQUEUED`, `WORKER_JOB_PROCESSED`) и **Supabase SQL** (`mkt_lead_ingest_queue` + `mkt_sandbox_leads` `12 → 13`, `project_id = 101`, `assigned_manager_id`, `NEEDS_REVIEW`).
3. Проверить дедупликацию по новому `leadgen_id` (без создания второй заявки в Meta).
4. **Немедленно выполнить rollback Render в MOCK** (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN` и `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`) и сообщить мне для финальной проверки `/health` и заполнения раздела 3 этого отчёта.

---

## 3. Фактические результаты Live E2E (будет заполнено после прогона)

- *Ожидает активации Live-окна, подтверждения `/health`, создания 1 новой тестовой заявки и отката Render.*
