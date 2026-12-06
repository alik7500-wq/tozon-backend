# CURRENT_TASK.md

- **ID задачи:** `R09.7.1` — Актуализация блокеров выпуска CRM-sales (`SECURITY_FAIL` vs `ACCESS_BLOCKED`)
- **Статус:** **`BLOCKED`** — дополнен отчёт [R09_7_PRODUCTION_PREFLIGHT_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_7_PRODUCTION_PREFLIGHT_REPORT.md): подтверждён `SECURITY_FAIL` (`users`/`leads`/`deals`/`projects` с `relrowsecurity=false` и `anon`/`authenticated` CRUD в каталоге `2026-12-03` и live `anon` `206`), отделён от `ACCESS_BLOCKED` (`DATABASE_URL`/Render env/Vercel SHA), согласован порядок с веткой `R10–R15` (`origin/fix/r10-supabase-access`) без конкурирующего фикса и зафиксирована процедура свежего `pg_dump` + изолированного `pg_restore`.
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
