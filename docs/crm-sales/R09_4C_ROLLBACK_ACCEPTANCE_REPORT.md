# R09.4C.1: Отчёт о приёмке совместимого отката и повторного обновления

- **Дата:** 2026-12-03
- **Текущий Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `e57dc22f744019f960888c04fa4122780fcf9d47`
- **Текущий Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Точка отката:** Backend `261018ef557e54fbcfd0b31475fcb538c164201f`, Frontend `27371824b27b68f9b2ff5420fe3e7ea303982132`
- **Среда:** Docker Compose `tozon-r09-4a-staging` (`postgres:16.4-alpine`, `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine`), реальный `nginx` с [nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf), синтетические данные, внешние вызовы отключены.

---

## 1. Раздельные итоговые статусы R09.4C.1

| Аспект приёмки | Статус | Фактический результат и доказательство |
|---|---|---|
| **Соответствие production-схеме** | **`NOT_VERIFIED`** | В репозитории отсутствует канонический dump production-схемы; базовые таблицы (`sections`, `floors`, `units`, `deals`, `deal_payment_schedules`, `payments`, `leads` и др.) созданы в `init-r09-4a-staging.mjs` + `30` миграций `038`..`082`. |
| **Резервное копирование и восстановление** | **`PASS`** | `pg_dump` `tozon_staging_test` -> восстановление в отдельную БД `tozon_staging_restore_test`: все 3 лида и связанные таблицы восстановлены (`3 === 3`). |
| **Сохранность данных при откате (`060`–`082`)** | **`PASS`** | Двукратный прогон [app_rollback_060_082_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_082_preserve_data.sql): выключены `crm_outbox_settings`, `lead_distribution_settings`, `call_ai_settings`, `crm_automation_rules`; освобождены `PROCESSING` lease (`outbox` -> `FAILED`, `call_ai_analyses` -> `QUEUED`); `leads.status` выровнен по `SIGNED`-сделкам. |
| **Реальный `nginx` и изоляция порта** | **`PASS`** | `docker exec ... nginx -t` прошёл; из клиентского контейнера шлюз `nginx:80` доступен (`200`), прямой порт `55481` недоступен (`DIRECT_BLOCKED`); все `14` запрещённых маршрутов записи (включая `PUT/PATCH/DELETE /api/leads/:id`, `POST /api/leads`, `webhook`, `tasks`, `contacts`, `instagram/send`, `calls`) вернули **`503`** при `0` изменений в БД (`dbUnchangedAfterBlockedWrites: true`). |
| **Работоспособность защищённой старой версии (`261018ef` + `27371824`)** | **`PASS` на локальном стенде** (`PARTIAL` до сверки с prod-дампом) | `27371824` `vite build` **`PASS`** (`6.17s`); на `261018ef` за реальным `nginx` пройдены `GET /api/auth/me`, `/api/projects`, `/api/leads`, `/api/deals` (**`200`**, с реальным `paid_amount_minor: 25000000` и `first_payment_date`). |
| **Повторное обновление и инварианты** | **`PASS`** | После возврата на `feat/crm-sales-completion` и `POST /api/outbox/run-once` (`200`): сохранены активный и `MERGED` контакты (`contact_merge_audit`), точные сроки задач (`due_at`, `due_date_only=false`, `Asia/Dushanbe`), `crm_instagram_send_operations` (`UNKNOWN`/`CONFIRMED`), `call_ai_analyses` (`READY` + `confirmed_task_id`), `DONE` outbox не переобработан (`attempts=0`), `crm_automation_rules` выключены, `anon` RPC возвращает `401/403`. |

---

## 2. Выполненные команды и проверки
- `node server/src/scripts/verify-r09-4c-rollback-pg.mjs`: **`PASS`** (`nginxSyntaxOk: true`, `networkIsolationProof: "200|\nDIRECT_BLOCKED"`, `oldDealsReadVerified: true`, `blockedWritePathsCount: 14`, `dbUnchangedAfterBlockedWrites: true`, `reUpgradeInvariantsVerified: true`).
- Целевая регрессия отката (`061_safe_migration_and_rollback.test.js`, `077_gap07_compatible_rollback.test.js`, `rollbackWriteGuard.test.js`): **`3/3` файла, `9/9` тестов `PASS`** (`5.62s`).

> **Ограничение:** поскольку канонический dump production-схемы отсутствует (`production_schema_parity = NOT_VERIFIED`), финальная точка отката для production остаётся в статусе **`PARTIAL`** до проверки на обезличенной копии production-базы.
