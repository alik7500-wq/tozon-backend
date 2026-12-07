# CURRENT_TASK.md

- **ID задачи:** `R09.8` — Интеграция кандидатов CRM-sales с исправлениями безопасности `R10–R15`
- **Статус:** **`INTEGRATION_VERIFIED (BACKUP_SKIPPED_BY_OWNER)`** — созданы интеграционные ветки `integration/r09-8-crm-sales-with-r10` (backend `470e1bddf74fd213b74b25f96b1bb311afeeb61b`, frontend `51794c0706db0bf8d5c32f04e82cf90ec6960183`) без посторонних фич `R14`; на одноразовом `PostgreSQL 17.6` + `PostgREST v12.2.3` подтверждены `R11-A`/`R10`/`R11-C` + `060–082` (`OPEN_TABLES_FOR_ANON_AUTH=0`, `OPEN_SEQUENCES_FOR_ANON_AUTH=0`, `SERVICE_ROLE_MISSING_PRIVS=0`, 10 RPC закрыты, PostgREST `401`/`403`, `verify-r09-4f1-contract-run.mjs` и [r09_8_int_remaining_smoke.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_8_int_remaining_smoke.json) `PASS`), backend регрессия `41/41` (`187/187`), frontend `12/12` (`46/46`) и `vite build` `PASS`. Бэкап production пропущен по указанию владельца (`SKIPPED_BY_OWNER`). См. [R09_8_SECURITY_INTEGRATION_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_8_SECURITY_INTEGRATION_REPORT.md).
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
