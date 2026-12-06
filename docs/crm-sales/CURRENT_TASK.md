# CURRENT_TASK.md

- **ID задачи:** `R09.7` — Проверка допуска к выпуску CRM-sales (`Production Preflight`)
- **Статус:** **`BLOCKED`** — Render live SHA подтверждён (`80b1b0bc3f338a5025d02d9a00e32a02081cff84`), таблицы `060–082` на prod ещё не применены (`PGRST205`), `r09_6_1_rollback_result.json` очищен от логов ([r09_6_1_rollback_raw.log](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_raw.log)), подготовлен список `2` проектов и `10` сотрудников; **блокеры:** отсутствует свежий production `pg_dump` + тест восстановления (`HAS_DATABASE_URL_ENV=False`), нет доступа к env Render / git SHA Vercel / `pg_catalog` после `2026-12-05` — см. [R09_7_PRODUCTION_PREFLIGHT_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_7_PRODUCTION_PREFLIGHT_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
