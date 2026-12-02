# CURRENT_TASK.md

- **ID задачи:** `R09.3` — Общий регрессионный прогон и фиксация оставшихся блокеров выпуска TOZON CRM
- **Статус:** `DONE` (CRM-sales регрессия полностью `PASS`: backend `25/25` файлов [`107/107`], frontend `10/10` файлов [`44/44`], `vite build` `PASS`, Call AI Chromium E2E `PASS`; исправлен `071_r09_2_gap01_distribution.test.js`; `oxlint` `17 errors`; полный прогон содержит задокументированные pre-existing/env падения; все live/PG/load-блокеры сохранены как `NOT_RUN`/`BLOCKED` — см. [R09_3_REGRESSION_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_3_REGRESSION_REPORT.md))
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
