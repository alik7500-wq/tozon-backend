# CURRENT_TASK.md

- **ID задачи:** `R09.9` — Репетиция переключения на защищённый кандидат (`READY_FOR_APPROVAL`)
- **Статус:** **`READY_FOR_APPROVAL`** *(при обязательном условии свежего бэкапа перед выкатом)* — на одноразовом `PostgreSQL 17.6` + `PostgREST v12.2.3` воспроизведён точный порядок переключения (`pre-060` → `service_role` + `470e1bdd`/`51794c07` → `R11-A` → `R10` → `R11-C` → `060–082`: `OPEN_TABLES_FOR_ANON_AUTH=0`, `OPEN_SEQUENCES_FOR_ANON_AUTH=0`, `OPEN_OR_UNGRANTED_060_082_RPCS=0`); в реальном браузере (`Playwright Chromium`) при закрытом `anon` подтверждены вход, проекты, шахматка/обновление статуса квартиры `101` (`PATCH 200`), 3D, лиды и карточка, договоры, финансы (`0` прямых запросов к Supabase из `84` запросов); подтверждены отключённые Instagram Send (`503`), Call AI и outbox (`DISABLED_ENV_AND_DB`). **Резервная копия production пропущена по решению владельца (`SKIPPED_BY_OWNER`), не пройдена и не создавалась в рамках задачи.** См. [R09_9_CUTOVER_REHEARSAL_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_9_CUTOVER_REHEARSAL_REPORT.md).
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
