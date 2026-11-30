# CURRENT_TASK.md

- **ID задачи:** `GAP-02A.1` — Безопасность и завершённость backend ИИ-анализа звонков (`081_gap02a_1_call_ai_hardening.sql`): проверка прав по `idempotency_key` + `request_fingerprint` (`403`/`409`), транзакционная RPC подтверждения задачи (`fn_confirm_call_ai_task`), завершение жизненного цикла lease (`fn_renew_call_ai_lease`, переход зависших последних попыток в `FAILED` / восстановление `ai_completed_at`), потоковое ограничение загрузки аудио и проверка `fragment_ref` по реальным `transcript_segments`
- **Статус:** `DONE` (`081_gap02a_1_call_ai_hardening.test.js` 5/5 + `080_gap02a_call_ai_queue.test.js` 4/4 + `moizvonki.test.js` 7/7 + `076_gap08_task_due_time.test.js` 4/4 + `060_crm_sales_completion_foundation.test.js` 1/1 + `077_gap07_compatible_rollback.test.js` 2/2 = 23/23 `PASS` в PGlite/Supertest; реальный PostgreSQL/PostgREST, живой Moizvonki, OpenAI и RU/TJ выборка `A49` — `NOT_RUN` / `BLOCKED`)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.3` — Общий прогон и регрессия backend + frontend (все `P0`-блокеры `GAP-01`, `GAP-05`, `GAP-07`, `GAP-08` закрыты в изолированной среде).
