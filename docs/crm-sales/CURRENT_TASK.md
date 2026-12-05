# CURRENT_TASK.md

- **ID задачи:** `R09.6` — Подготовка кандидата выпуска CRM-sales (`release/r09-crm-sales-candidate`)
- **Статус:** **`READY FOR OWNER MERGE/DEPLOY`** — подготовлены кандидаты с интеграцией актуальных `origin/main` без конфликтов: backend `60689e9567a778f2da8dcac6b7c06478cdf40ff9` (`67dc0d07` + `80b1b0bc`), frontend `5d5e7ac3175af6667b3633bc3a1f354711f381ad` (`34870040` + `3e8050b5`); пройдены целевая регрессия (`29/29` = `122/122`, `4/4` = `22/22`, `11/11` = `45/45`), `vite build` (`6809` модулей) и staging `PG 17.6` smoke (`verify-r09-4f1-contract-run.mjs` + [r09_6_rc_remaining_smoke.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_rc_remaining_smoke.json)); Instagram и Call AI выключены (`BLOCKED` `A02`/`A49`) — см. [R09_6_RELEASE_CANDIDATE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_6_RELEASE_CANDIDATE_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
