# M04.4C-C4 — Действия владельца для запуска контролируемого Live Sandbox E2E

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Текущий статус:** **`READY`** (Live Worker ВЫКЛЮЧЕН, тестовая заявка НЕ создавалась, ожидается ваше разрешение)

---

## Шаг 1. Подтвердить разрешение на Live Sandbox E2E (окно до 30 минут)

Напишите в чате разрешение на выполнение M04.4C-C4 Live Sandbox E2E. До вашего явного разрешения Live Worker не включается.

---

## Шаг 2. Обновить Render Sandbox (`tozon-marketing-webhook-sandbox`)

1. В Render Dashboard → **`tozon-marketing-webhook-sandbox`** → **Environment** добавить / обновить:
   ```text
   MARKETING_LEAD_ADS_ENABLED=true
   MARKETING_LEAD_ADS_PROVIDER=live
   MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true
   MARKETING_LEAD_ADS_WORKER_ENABLED=true
   MARKETING_LEAD_ADS_RECOVERY_ENABLED=false
   MARKETING_SANDBOX_CRM_INTAKE_ENABLED=true
   MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413
   MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122
   META_LEAD_ADS_PAGE_ID=1353508414520413
   META_LEAD_ADS_FORM_ID=1097543083291122
   META_LEAD_ADS_PILOT_PROJECT_ID=101
   META_API_VERSION=v27.0
   META_LEAD_ADS_PAGE_TOKEN=<ваш SYSTEM_USER Token или Page Access Token>
   ```
   *(Если вставлен `SYSTEM_USER Token`, `LiveMetaLeadAdsProvider` автоматически обменяет его в памяти на Page Access Token через `GET /1353508414520413?fields=id,name,access_token`.)*
2. Нажать **Manual Deploy → Deploy latest commit** (ветка `feat/ai-marketing`, коммит C4).
3. Убедиться, что `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` возвращает:
   - `ok: true`, `dbReachable: true`, `isMock: false`, `webhookEnabled: true`, `workerEnabled: true`, `hasPageToken: true`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`.

---

## Шаг 3. Создать ровно 1 синтетическую тестовую заявку в Meta

1. Открыть **Meta Lead Ads Testing Tool**:
   `https://developers.facebook.com/tools/lead-ads-testing/`
2. Выбрать:
   - **Page:** `TOZON PLAZA` (`1353508414520413`)
   - **Form:** `TOZON PLAZA — CRM Integration Test` (`1097543083291122`)
3. Нажать **Create Lead** (или **Preview Form** с синтетическими данными без реальных ПДн, например `Test User Tozon`, `test.sandbox@example.com`, `+992920000001`).
4. Сообщить в чат `leadgen_id` (или время создания) — мы зафиксируем логи Render, результат обработки воркера, запись в Sandbox БД (`sxhbruwgjaeoritzpmkh`), проверку дедупликации и оформим `M04_4C_C4_LIVE_E2E_REPORT.md`.

---

## Шаг 4. Обязательный откат после теста

Сразу после подтверждения всех 12 пунктов E2E выполнить `M04_4C_C4_ROLLBACK_PLAN.md`:
- вернуть `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`;
- удалить `META_LEAD_ADS_PAGE_TOKEN` из Render Environment.
