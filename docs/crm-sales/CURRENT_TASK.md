# CURRENT_TASK.md

- **ID задачи:** `R09.4F.1` — Единый воспроизводимый staging-стенд на согласованной production-структуре (`PostgreSQL 17.6`)
- **Статус:** **`PASS`** — единый инициализатор [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs) (`112` таблиц, `121` функция, `40` триггеров, `tozon_internal.customer_pko_counter` с `last_number >= 94`, `060–082` `23/23`), сидинг `≥ 2x` в [load-test-gap09-n02.mjs](file:///d:/tozon-crm/server/src/scripts/load-test-gap09-n02.mjs) (`5/5` unit), короткий контрактный прогон [verify-r09-4f1-contract-run.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4f1-contract-run.mjs) (`PASS`, `0` остаточных записей) — см. [R09_4F_1_UNIFIED_STAGING_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_1_UNIFIED_STAGING_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `91da0f9ce34904d14fe032bd192096a372783325`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
