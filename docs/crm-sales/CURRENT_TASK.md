# CURRENT_TASK.md

- **ID задачи:** `R09.4A` — Подготовка и первичная проверка изолированного staging-контура
- **Статус:** `PARTIAL` (чистые worktree на `e7a497c` и `3487004` подтвердили `PASS` для `058` [3/3], `InstagramInboxPage` [11/11] и `vite build`; подготовлены [docker-compose.r09-4a.yml](file:///d:/tozon-crm/server/docker-compose.r09-4a.yml) и [verify-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4a-staging.mjs); запуск PostgreSQL+PostgREST — `NOT_RUN` [`exit 2`], т.к. Docker Desktop не поднял `dockerDesktopLinuxEngine` и `postgrest` локально не установлен — см. [R09_4A_STAGING_SETUP_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4A_STAGING_SETUP_REPORT.md))
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
