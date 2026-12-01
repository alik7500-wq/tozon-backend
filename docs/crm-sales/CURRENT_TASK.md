# CURRENT_TASK.md

- **ID задачи:** `GAP-02C.2` — Исправление и фактический запуск приёмочного стенда ИИ-звонков (`verify-gap02c-browser-e2e.mjs` на реальном `createCallsRouter` + `CallAiWorkerService` + `PGlite` + Vite + Playwright Chromium; `verify-gap02c-call-ai-pg.mjs` — `fn_set_user_project_access`, восстановление через `CallAiWorkerService`, SQL-триггер отката, non-suppressed cleanup)
- **Статус:** `PARTIAL` (Playwright Headless Chromium E2E `PASS` [`taskCount: 1`]; Call AI PGlite `080`–`082` + `moizvonki` `19/19 PASS`; фактический прогон PG+PostgREST `NOT_RUN` [`exit 2`]; живые Moizvonki/OpenAI/RU-TJ `A49` `BLOCKED`; подробности в [GAP_02C_ACCEPTANCE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/GAP_02C_ACCEPTANCE_REPORT.md))
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.3` — Общий прогон и регрессия backend + frontend (все `P0`-блокеры `GAP-01`, `GAP-05`, `GAP-07`, `GAP-08` закрыты в изолированной среде).
