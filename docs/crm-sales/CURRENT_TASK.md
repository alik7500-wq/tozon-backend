# CURRENT_TASK.md

- **ID задачи:** `R09.6.1` — Блокировка живой отправки Instagram и проверка отката на актуальном `main`
- **Статус:** **`READY FOR OWNER MERGE/DEPLOY`** — добавлен явный серверный запрет отправки `INSTAGRAM_LIVE_SEND_ENABLED=false` (default `false` → `503 INSTAGRAM_LIVE_SEND_DISABLED`, `0` вызовов Meta; проверены все 5 выключателей `sync`/`inbox`/`OAuth`/`webhook`/`send`), обновлён кандидат backend `4dfd3e3922244c36e10ba7e1675bfc5557d7746f` (frontend `5d5e7ac3175af6667b3633bc3a1f354711f381ad`), пройден полный цикл отката с точной парой `80b1b0bc3f338a5025d02d9a00e32a02081cff84` + `3e8050b5db776f03751585dbaf01a6deab94f178` за реальным `nginx` ([r09_6_1_rollback_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_result.json)) и затронутые тесты (`10/10` = `56/56`) — см. [R09_6_RELEASE_CANDIDATE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_6_RELEASE_CANDIDATE_REPORT.md)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
