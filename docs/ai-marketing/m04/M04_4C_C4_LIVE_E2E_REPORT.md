# M04.4C-C4 — Отчёт о Live E2E Verification (Meta Lead Ads → TOZON CRM Sandbox)

**Дата и время проверки:** `15.12.2026 03:51` (Asia/Dushanbe) / `2026-12-14T22:51:16Z`  
**Ветка:** `feat/ai-marketing`  
**Идентификаторы:** App `1693612795557994` · Page `1353508414520413` (`TOZON PLAZA`) · Form `1097543083291122` (`TOZON PLAZA — CRM Integration Test`) · System User `TozonMarketing`

## Итоговый статус: **`LIVE_E2E_BLOCKED`**

*(Не присвоен `LIVE_E2E_PASS`, так как доставка `leadgen` Webhook и создание записи в Sandbox CRM не подтверждены; `PRODUCTION_BLOCKED` сохраняется.)*

---

## 1. Фактические результаты проверок

| № | Этап / Проверка | Фактический результат | Статус |
|---|---|---|---|
| 1 | Render Sandbox `/health` (`03:51:16` Душанбе) | `HTTP 200`, `ok: true`, `provider: "LIVE_META_LEAD_ADS_PROVIDER"`, `isMock: false`, `webhookEnabled: true`, `workerEnabled: true`, `workerActive: true`, `hasPageToken: true`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, `sandboxCrmIntakeEnabled: true`, `dbReachable: true` (`aws-1-eu-central-1.pooler.supabase.com:6543`), автостоп: `2026-12-14T23:11:25.267Z` (**`04:11:25` Душанбе**) | **PASS** |
| 2 | Повторная проверка `leadgen_tos_accepted` | `GET /v27.0/1353508414520413?fields=id,name,leadgen_tos_accepted` → **`leadgen_tos_accepted: true`** | **PASS** |
| 3 | Существующая подписка `leadgen` (GET-only) | `GET /v27.0/1353508414520413/subscribed_apps` → `TOZON AI Marketing` (`1693612795557994`), `subscribed_fields: ["leadgen"]`, `targetAppSubscribed: true` | **PASS** |
| 4 | Проверка счётчика заявок на форме | `GET /v27.0/1097543083291122?fields=id,name,status,leads_count` → `status: "ACTIVE"`, **`leads_count: 1`** (заявка в Meta создана) | **PASS** |
| 5 | Получение `leadgen_id` и данных заявки через Graph API | `GET /v27.0/1097543083291122/leads` → `200 OK`, **`data: []` (0 записей)**; `GET /v27.0/1097543083291122/test_leads` → `200 OK`, **`data: []` (0 записей)** | **BLOCKED** |
| 6 | Журналы Render с `03:45` Душанбе (`22:45 UTC`) | Недоступны агенту локально (`RENDER_CLI_NOT_INSTALLED`, нет API-доступа к Render Dashboard) — требуется проверка владельцем | **UNVERIFIED** |
| 7 | Поступление `leadgen` Webhook и проверка подписи | Не подтверждено без Render Logs и Sandbox БД | **UNVERIFIED** |
| 8 | Очередь `mkt_lead_ingest_queue` и создание лида в `mkt_sandbox_leads` | Изолированная БД `sxhbruwgjaeoritzpmkh` находится в отдельной организации Supabase (недоступна через Production MCP) — требуется SQL-проверка владельцем | **UNVERIFIED** |
| 9 | Дедупликация по `leadgen_id` | Не выполнена (нет подтверждённого `leadgen_id` в очереди) | **UNVERIFIED** |
| 10 | Изоляция Production CRM, `yeslzrrcwgcqfxhgbrqk`, `main`, Instagram Direct, `POPUTKI.ONLINE` | Полностью сохранена; новые заявки в Meta не создавались, существующая не удалялась, токены не раскрывались | **PASS** |

---

## 2. Диагноз: почему `leads_count: 1`, но `leads: []` и в Meta статус `Pending`

1. **Вероятная причина №1 — Leads Access Manager (LAM):**
   - Симптом **`leads_count: 1` при одновременном `GET /{form_id}/leads → data: []`** является стандартным поведением Meta Leads Access Manager, когда у приложения **`TOZON AI Marketing` (`1693612795557994`)** или системного пользователя **`TozonMarketing` (`61597344994611`)** отсутствует явная привязка в **Business Settings → Integrations → Leads Access → `TOZON PLAZA` (`1353508414520413`)**.
   - В этом режиме Meta не возвращает ошибку доступа, а молча отдаёт пустой массив `data: []` и может не доставлять `leadgen` Webhook в приложение.
2. **Вероятная причина №2 — статус `Pending` в Meta Lead Ads Testing Tool:**
   - В интерфейсе `https://developers.facebook.com/tools/lead-ads-testing/` статус остаётся `Pending` до нажатия кнопки **Track Status** (которая показывает фактический HTTP-код ответа Webhook или причину сбоя доставки от Meta).
3. **Необходимая проверка со стороны владельца (для точного закрытия причины):**
   - Нажать **Track Status** в Meta Lead Ads Testing Tool (проверить код ответа и `leadgen_id`).
   - Проверить **Render Logs** сервиса `tozon-marketing-webhook-sandbox` с `03:45` Душанбе (`22:45 UTC`) на наличие событий `WEBHOOK_RECEIVED` / `WEBHOOK_SIGNATURE_VERIFIED` / `LEAD_EVENT_ENQUEUED` / `WORKER_JOB_PROCESSED`.
   - Проверить в **Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) → SQL Editor** таблицы `public.mkt_lead_ingest_queue` и `public.mkt_sandbox_leads`.
   - Проверить **Business Settings → Integrations → Leads Access** для страницы `TOZON PLAZA` (`1353508414520413`) → вкладки **CRMs** (`TOZON AI Marketing`) и **People / System Users** (`TozonMarketing`).

---

## 3. Автостоп и обязательный откат (`M04_4C_C4_ROLLBACK_PLAN.md`)

- Серверный автостоп Live Worker сработает автоматически в **`04:11:25` Asia/Dushanbe** (`2026-12-14T23:11:25.267Z`), после чего `workerActive` станет `false` и обработка очереди заблокируется кодом `MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED`.
- **Обязательное действие владельца по завершении проверки логов:** выполнить откат Render Environment (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN`) и подтвердить `GET /health` → `isMock: true`, `workerEnabled: false`, `hasPageToken: false`.
