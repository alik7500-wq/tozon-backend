# CURRENT_TASK.md

- **ID задачи:** `R09.4E.3` — Проверка миграций `060–082` с существующими production-функциями и триггерами (`PostgreSQL 17.6`)
- **Статус:** **`PASS` (`112` таблиц, `121/121` функций, `40/40` триггеров восстановлены на `PG 17.6`; `060–082` `23/23 OK`; все `5` совместных сценариев `PASS`; `0` новых публичных прав на таблицы)** — см. [R09_4E_3_FUNCTION_TRIGGER_PARITY_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4E_3_FUNCTION_TRIGGER_PARITY_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `f9d86c9ec02df7c40212740e0d7714f88bab463b`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
