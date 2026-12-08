# CURRENT_TASK.md

- **ID задачи:** `R09.9.2` — Доказательство невозможности обхода rollback-шлюза (`ISOLATION_VERIFIED`, `READY_FOR_APPROVAL`)
- **Статус:** **`READY_FOR_APPROVAL`** (`ISOLATION_VERIFIED`) — подготовлена воспроизводимая конфигурация [docker-compose.r09-9-2-rollback-isolation.yml](file:///d:/tozon-crm/server/docs/crm-sales/docker-compose.r09-9-2-rollback-isolation.yml) + [nginx-r09-9-2-rollback-gateway.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-r09-9-2-rollback-gateway.conf) (`rollback_backend` `53bd0622` в `internal: true` сети без `ports:`, `rollback_gateway` `nginx` для клиентов). Из изолированного контейнера `client_probe` подтверждены чтения через `nginx` (`200`), блокировка несовместимых записей (`503`), недоступность прямого подключения к `rollback_backend` (`reachable: false` / `ETIMEDOUT`) и неизменность БД (`leads=1, tasks=0, contacts=0, lead_stage_history=0, ig_send_ops=0`). Для Render зафиксировано требование использовать Private Service (`type: pserv` без `*.onrender.com`) либо единый контейнер `nginx` + `node` (`127.0.0.1:4101`), с отключением старого `*.onrender.com` Web Service. Бэкап остаётся `SKIPPED_BY_OWNER`. См. [R09_9_2_GATEWAY_ISOLATION_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_9_2_GATEWAY_ISOLATION_REPORT.md).
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (база `04cd0f9c64329a3296f26e5739639c8aa74063cd`)
  - `alik7500-wq/tozon-crm`: `a00` (`34870040106d21a26a7b5c03bb62190c31fe0381`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
