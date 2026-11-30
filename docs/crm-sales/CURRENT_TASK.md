# CURRENT_TASK.md

- **ID задачи:** `GAP-03.1` — Соответствие preview исполнению, ограниченная пагинация / режим `SAMPLE`, строгий `toggle` (CAS + `boolean` + `expected_version`), согласованные сроки SLA (`Asia/Dushanbe`) и усиленная валидация `/crm-rules`
- **Статус:** `DONE` (`079_gap03_crm_rules_full_cycle.test.js` 1/1 + `079_gap03_1_rules_consistency.test.js` 4/4 + `068_outbox_worker.test.js` 8/8 + `071_r09_1_1_outbox_gate.test.js` 5/5 = 18/18 `PASS` в PGlite; UI `CrmRulesPanel.test.jsx` 2/2 `PASS` + `vite build` `PASS`; live PG / browser E2E — `NOT_RUN`)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.3` — Общий прогон и регрессия backend + frontend (все `P0`-блокеры `GAP-01`, `GAP-05`, `GAP-07`, `GAP-08` закрыты в изолированной среде).
