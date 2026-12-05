# CURRENT_TASK.md

- **ID задачи:** `R09.4F.3` — Финальная нагрузочная приёмка `N-02` / `A52` на едином staging `PostgreSQL 17.6`
- **Статус:** **`PASS`** — на едином staging `PostgreSQL 17.6` (`121` функция, `40` триггеров, `060–082` `23/23`) выполнен API-прогон `60s` (`2` процесса, `10` сессий, профиль `≥ 2x` подтверждённого baseline: все read P95 ≤ `214.75 ms`, `0` ошибок/таймаутов/нарушений инвариантов) и Chromium E2E (`N = 20` A → B DOM: fallback polling P95 = `5258.01 ms ≤ 7000 ms`, история в DOM `20/20` P95 = `812.74 ms`, `0` ошибок браузера; push ≤ `3000 ms` не заявляется) — см. [R09_4F_3_FINAL_LOAD_ACCEPTANCE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_3_FINAL_LOAD_ACCEPTANCE_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `9268b9fa254694d68896626f4343544142fc255a`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
