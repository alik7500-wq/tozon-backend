# M04.4C-C4.2 — E2E Recovery & Existing Lead Verification Report

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Целевой существующий лид:** `Lead ID = 1155146997509754`  
**Page ID:** `1353508414520413` (`TOZON PLAZA`) · **Form ID:** `1097543083291122` (`TOZON PLAZA — CRM Integration Test`)  
**Sandbox Supabase:** `sxhbruwgjaeoritzpmkh`

---

## 1. Статус проверки существующего лида `1155146997509754`

Получение лида через Meta Graph API (`GET /1155146997509754`) **НЕ считается** доказательством доставки Webhook. Фактическое состояние проверок:

| Проверка | Статус | Причина |
|---|---|---|
| Получение Webhook от Meta и проверка подписи | **`BLOCKED`** | Render Logs сервиса `tozon-marketing-webhook-sandbox` недоступны агенту напрямую |
| Запись в `mkt_lead_ingest_queue` и результат Worker | **`BLOCKED`** | Изолированная БД `sxhbruwgjaeoritzpmkh` находится в отдельной организации Supabase |
| Запись в `mkt_sandbox_leads` и статус `NEEDS_REVIEW` | **`BLOCKED`** | Требует выполнения SQL-запроса владельцем в Supabase Sandbox |
| Дедупликация в изолированной тестовой среде (PGlite) | **`PASS`** (локально) / **`BLOCKED`** (облачно) | В локальной изолированной среде подтверждена строго для `1155146997509754` (`1` запись, `duplicates: 1`); в облачном Sandbox ожидает SQL-проверки |

---

## 2. Безопасные SQL-запросы для проверки владельцем в Supabase Sandbox (`sxhbruwgjaeoritzpmkh`)

Выполните в **Supabase Dashboard → проект `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`) → SQL Editor**:

```sql
-- 1. Проверка очереди входящих событий по Lead ID 1155146997509754
SELECT id, external_lead_id, meta_page_id, meta_form_id, project_id,
       status, quarantine_reason, attempt_count, last_error_code, created_at, updated_at
FROM public.mkt_lead_ingest_queue
WHERE external_lead_id = '1155146997509754'
ORDER BY created_at DESC;

-- 2. Проверка истории попыток обработки Worker
SELECT a.id, a.queue_id, a.attempt_number, a.status, a.error_code, a.started_at, a.finished_at
FROM public.mkt_lead_ingest_attempts a
JOIN public.mkt_lead_ingest_queue q ON q.id = a.queue_id
WHERE q.external_lead_id = '1155146997509754'
ORDER BY a.attempt_number ASC;

-- 3. Проверка создания лида в Sandbox CRM (без раскрытия лишних ПДн) и статуса NEEDS_REVIEW
SELECT id, project_id, external_source, intake_status, needs_review_reason, assigned_manager_code, created_at
FROM public.mkt_sandbox_leads
ORDER BY created_at DESC
LIMIT 5;

-- 4. Проверка отсутствия дубликатов по внешнему Lead ID
SELECT external_lead_id, COUNT(*) AS rows_count
FROM public.mkt_lead_ingest_queue
WHERE external_lead_id = '1155146997509754'
GROUP BY external_lead_id;
```

Также проверьте в **Render Dashboard → `tozon-marketing-webhook-sandbox` → Logs** строки за `15.12.2026 03:45–03:55` (Душанбе) / `2026-12-14 22:45–22:55 UTC` на наличие:
- `WEBHOOK_RECEIVED`
- `WEBHOOK_SIGNATURE_VERIFIED`
- `LEAD_EVENT_ENQUEUED` (`leadgen_id: "1155146997509754"`)
- `WORKER_JOB_PROCESSED`

---

## 3. Подготовленный контролируемый сценарий E2E Recovery (если первоначальный Webhook не дошёл)

Если SQL-запрос №1 покажет **0 строк** для `1155146997509754` (т.е. Meta не доставила Webhook в 03:45, потому что в тот момент разрешение «Лиды» ещё не было включено):

1. **НЕ создавать новую заявку в Meta** и **НЕ ослаблять валидацию телефонов**.
2. Валидация `1155146997509754` в изолированном автотесте `m04_4c_c4_2_liveAutoStopAndRecovery.test.js #4` уже подтверждена:
   - 1-я доставка подписанного Webhook с `leadgen_id: "1155146997509754"`, `page_id: "1353508414520413"`, `form_id: "1097543083291122"` → `enqueued: 1` → Worker читает лид → dummy phone не проходит валидацию → `outcome: "COMPLETED"`, **`intakeStatus: "NEEDS_REVIEW"`** (валидация телефонов сохранена в полном объёме).
   - 2-я доставка того же `leadgen_id: "1155146997509754"` → `enqueued: 0`, **`duplicates: 1`**, в `mkt_sandbox_leads` остаётся ровно **1 запись**.
3. Для облачного E2E Recovery существующего `1155146997509754` (после отдельного разрешения владельца и деплоя коммита C4.2):
   - Установить жёсткий абсолютный `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT` на `+15 минут` UTC (например, `2026-12-15T12:15:00Z`) вместе с allowlist `1353508414520413` / `1097543083291122`.
   - Запустить однократный **Recovery Sync** по форме `1097543083291122` (или подписанный Webhook replay существующего `1155146997509754`), без создания новой заявки в Meta.
   - Убедиться в создании ровно 1 записи (`NEEDS_REVIEW`), повторно прогнать `1155146997509754` для подтверждения `duplicates: 1`, и дождаться/выполнить откат.
