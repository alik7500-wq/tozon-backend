# CURRENT_TASK.md

- **ID задачи:** `R09.5.1` — Закрытие оставшихся проверок (`A06/A07`, `A39`, `A41`, `A43`, `A50`) и исправление эксплуатационного пакета
- **Статус:** **`DONE`** — на едином staging `PostgreSQL 17.6` пройдены все 6 оставшихся сценариев ([r09_5_1_remaining_pg_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_5_1_remaining_pg_result.json)), исправлены флаги (`is_enabled`, оба выключателя пула, обязательный `nginx` + изоляция `261018ef`), уточнено происхождение браузерного JSON и добавлены SHA в [verify-r09-4d-browser-load.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4d-browser-load.mjs); live `A02`/`A49` остаются `BLOCKED` — см. [R09_5_RELEASE_READINESS_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_5_RELEASE_READINESS_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
