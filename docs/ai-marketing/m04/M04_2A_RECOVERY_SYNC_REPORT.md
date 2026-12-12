# M04.2A — Отчёт по Recovery Sync и защите от устаревших воркеров

- **Реализация:** [recoverySync.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/recoverySync.service.js), [leadQueue.repository.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadQueue.repository.js)

## 1. Recovery Sync (§10)

- Вызывается строго вручную / по запросу (автоматический cron **отключён**), защищён feature flag `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false` по умолчанию.
- Поддерживает cursor pagination (`after`), ограничение `maxPages` (по умолчанию 5, макс. 20), настраиваемое окно `windowDays` (не считает 90 дней гарантированными Meta), per-`(projectId, formId)` checkpoint и in-flight lock (`RECOVERY_SYNC_IN_FLIGHT`, HTTP `409`) против параллельных запусков.
- Маршрутизация проверяется строго через `mkt_lead_channel_bindings` — неизвестная форма или страница отклоняется (`422 RECOVERY_BINDING_NOT_FOUND`).
- Все найденные заявки ставятся в `mkt_lead_ingest_queue` через `enqueueEvent()` (техническая дедупликация `ON CONFLICT DO NOTHING`) с возвратом подробного отчёта `{ pagesFetched, fetchedTotal, newEnqueued, duplicates, rejected, truncatedByPageLimit, checkpointIso }`.

## 2. Fencing Token против устаревшего воркера (§3)

- В `leadQueue.repository.js` (`markCompleted`, `markRetryOrDeadLetter`) добавлена монотонная проверка `WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $workerId AND attempts = $expectedAttempt`.
- Если воркер `worker-A` (`attempt=1`) завис, его lease истёк, задача восстановлена `recoverStuckJobs()` и захвачена `worker-B` (`attempt=2`), то запоздалый `worker-A` получает `null` (`STALE_WORKER_FENCED`) и не может перезаписать результат `worker-B`.
