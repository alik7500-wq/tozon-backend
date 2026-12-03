# CURRENT_TASK.md

- **ID задачи:** `R09.4C` — Проверка совместимого отката (`060`–`082`) и повторного обновления на локальном `PostgreSQL 16.4` + `PostgREST v12.2.3`
- **Статус:** **`PARTIAL`** (сохранность данных при откате, backup/restore, шлюз [nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf), повторное обновление и целевая регрессия `9/9` — **`PASS`**; старый `/api/leads` `200`, однако `/api/deals` на `261018ef` вернул `500` из-за отсутствия пред-060 финансовых таблиц в тестовой инициализации и `production_schema_parity = NOT_VERIFIED` — см. [R09_4C_ROLLBACK_ACCEPTANCE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4C_ROLLBACK_ACCEPTANCE_REPORT.md))
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.4` — Staging PostgreSQL/PostgREST, 2-процессная проверка (`GAP-01`, `GAP-02C`, `GAP-07`, `GAP-09A.2` `N-02`/`A52`), проверка защищённой точки отката и разрешённые живые каналы (`A02`, `A49`).
