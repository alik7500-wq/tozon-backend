# CURRENT_TASK.md

- **ID задачи:** `R09.4E.1` — Актуализация baseline production, SQL-пакет каталогов и браузерная серия проверки истории
- **Статус:** **`PASS` для браузерной серии истории (`N=12`, P95 `543.76 ms`, `bgErrors=0`); baseline production зафиксирован (`leads=100`, `tasks=62`, `deals=108`, `user_notifications=1204`, `sales_plans=3`); `production_schema_parity = NOT_VERIFIED` до выполнения SQL-пакета каталогов** — см. [R09_4E_SCHEMA_BASELINE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4E_SCHEMA_BASELINE_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (финальный SHA браузерной проверки: `0abaa56`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
