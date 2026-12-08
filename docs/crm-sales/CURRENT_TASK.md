# CURRENT_TASK.md

- **ID задачи:** `R09.9.1` — Завершение безопасного порядка переключения и отката (`READY_FOR_APPROVAL`)
- **Статус:** **`READY_FOR_APPROVAL`** — подготовлен и проверен за `nginx` (`nginx-rollback-060-082.conf`) отдельный rollback-кандидат `rollback/r09-9-1-80b1b0bc-service-role` = `53bd062274e239f7a9495da41a79a4f54458c033` (от `80b1b0bc` с минимальным fail-closed `service_role` фиксом без подмены `SUPABASE_KEY`); на staging с `R10`/`R11` и `060–082` подтверждены вход, проекты, лиды, сделки, финансы (`/api/finance/income`, `/cashflow`, `/plan-fact` = `200`), блокировка несовместимых записей (`503`), закрытый `anon=401`/`auth=403` и обязательность сетевой изоляции от прямого обхода шлюза; в runbook определено окно обслуживания (закрытие трафика до переключения, открытие только после миграций, проектных прав и smoke; `/api/health` недостаточно); устранено противоречие по бэкапу (`SKIPPED_BY_OWNER` с описанием ограничения, без `STOP`). См. [R09_9_CUTOVER_REHEARSAL_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_9_CUTOVER_REHEARSAL_REPORT.md).
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
