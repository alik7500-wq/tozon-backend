# CURRENT_TASK.md

- **ID задачи:** `R09.4F.2` — Достоверная проверка RPC и повторная приёмка отката на едином staging `PostgreSQL 17.6`
- **Статус:** **`PASS`** — RPC-проверки в [verify-r09-4f1-contract-run.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4f1-contract-run.mjs) (`service_role` `200`, `anon` `401`/`42501`, `authenticated` `403`/`42501`, `has_function_privilege=false`, `SET LOCAL ROLE` `42501`, `0` остаточных записей) и полный цикл отката/повторного обновления [verify-r09-4c-rollback-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4c-rollback-pg.mjs) на едином стенде (`261018ef` + реальный `nginx:1.27-alpine` + `14` заблокированных путей записи `503` + сохранность данных и `0` остаточных записей) — см. [R09_4F_2_ROLLBACK_AND_RPC_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_2_ROLLBACK_AND_RPC_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `9412add58f0503295f780994a3252ef20b7d2b29`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
