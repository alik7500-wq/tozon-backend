# M04.1 — Отчёт по очереди обработки, ретраям и Dead Letter Queue (DLQ)

- **Реализация:** [leadQueue.repository.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadQueue.repository.js), [leadQueueWorker.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadQueueWorker.service.js)

## 1. Жизненный цикл задачи (`mkt_lead_ingest_queue`)

- **`RECEIVED`** → атомарный захват воркером через `FOR UPDATE SKIP LOCKED` → **`PROCESSING`** (`locked_by`, `lease_expires_at`, `attempts + 1`).
- Успешная обработка → запись в неизменяемую `mkt_lead_touchpoints` (с `masked_contact_preview`) → **`COMPLETED`** (повторный захват невозможен).
- Временная ошибка (`RATE_LIMIT`, `TIMEOUT`, `API_UNAVAILABLE`) при `attempts < max_attempts` → **`RETRY_PENDING`** с exponential backoff (`30s × 2^(attempts-1)`) и учётом `Retry-After`.
- Неисправимая ошибка (`AUTH_ERROR`, `META_LEAD_NOT_FOUND`) или исчерпание `max_attempts` → **`DEAD_LETTER`** с фиксацией `first_error_at`, `last_error_at`, `last_error_code`, `last_error_message` (прошедшим `scrubSecretsAndPii`), `dlq_reason` и полной `processing_history`.
- Неизвестная/неактивная страница при приёме Webhook → **`QUARANTINED`**.

## 2. Надёжность и восстановление

- **Параллельные воркеры:** проверено в тесте (`worker-A` + `worker-B` через `Promise.all`) — `FOR UPDATE SKIP LOCKED` гарантирует, что каждая задача обрабатывается строго одним воркером.
- **Зависшие задачи:** `recoverStuckJobs()` возвращает `PROCESSING` с истёкшим `lease_expires_at < NOW()` в `RETRY_PENDING` (или `DEAD_LETTER` при исчерпании попыток).
- **Ручной replay:** `replayDeadLetter(eventId, { actorId })` переводит `DEAD_LETTER` / `QUARANTINED` (после появления валидного binding) обратно в `RETRY_PENDING`, сбрасывая `attempts = 0` и сохраняя событие `MANUAL_REPLAY` в `processing_history`.
