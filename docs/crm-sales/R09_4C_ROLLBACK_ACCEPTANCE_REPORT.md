# R09.4C: Отчёт о приёмке совместимого отката и повторного обновления

- **Дата:** 2026-12-03
- **Текущий Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `00a27d198252421654357eb2929caa30c299dc4d`
- **Текущий Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Точка отката:** Backend `261018ef557e54fbcfd0b31475fcb538c164201f`, Frontend `27371824b27b68f9b2ff5420fe3e7ea303982132`
- **Среда:** Docker Compose `tozon-r09-4a-staging` (`postgres:16.4-alpine`, `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine`), синтетические данные, внешние вызовы отключены.

---

## 1. Раздельные итоговые статусы R09.4C

| Аспект приёмки | Статус | Фактический результат и доказательство |
|---|---|---|
| **Соответствие production-схеме** | **`NOT_VERIFIED`** | В репозитории отсутствует канонический dump production-схемы; базовые таблицы созданы в `init-r09-4a-staging.mjs` + `30` миграций `038`..`082`. |
| **Резервное копирование и восстановление** | **`PASS`** | `pg_dump` `tozon_staging_test` -> восстановление в отдельную БД `tozon_staging_restore_test`: все 3 лида и связанные таблицы восстановлены (`3 === 3`). |
| **Сохранность данных при откате (`060`–`082`)** | **`PASS`** | Двукратный прогон [app_rollback_060_082_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_082_preserve_data.sql): выключены `crm_outbox_settings`, `lead_distribution_settings`, `call_ai_settings`, `crm_automation_rules`; освобождены `PROCESSING` lease (`outbox` -> `FAILED`, `call_ai_analyses` -> `QUEUED`); `leads.status` выровнен по `SIGNED`-сделкам. |
| **Работоспособность защищённой старой версии (`261018ef` + `27371824`)** | **`PARTIAL`** (`DEGRADED` на `/api/deals`) | `27371824` `vite build` **`PASS`** (`6.17s`); `261018ef` за шлюзом ([nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf)): `/api/auth/me`, `/api/projects`, `/api/leads` — **`200`**; несовместимые записи (`PATCH /status`, `PATCH /assign`, `POST /instagram/send`, `POST /tasks`, `POST /contacts/merge`, `POST /calls/ai-analyses/*/confirm-task`) — **`503`**; `/api/deals` на локальной staging-схеме без пред-060 финансовых таблиц вернул **`500`**. Подтверждено отсутствие `rollbackWriteGuard.js` в `261018ef` (обязателен firewall против прямого доступа к порту). |
| **Повторное обновление и инварианты** | **`PASS`** | После возврата на `feat/crm-sales-completion` и `POST /api/outbox/run-once` (`200`): сохранены активный и `MERGED` контакты (`contact_merge_audit`), точные сроки задач (`due_at`, `due_date_only=false`, `Asia/Dushanbe`), `crm_instagram_send_operations` (`UNKNOWN`/`CONFIRMED`), `call_ai_analyses` (`READY` + `confirmed_task_id`), `DONE` outbox не переобработан (`attempts=0`), `crm_automation_rules` выключены, `anon` RPC возвращает `401/403`. |

---

## 2. Выполненные команды и проверки
- `node server/src/scripts/verify-r09-4c-rollback-pg.mjs` (с реальным `261018ef` в чистом worktree): `PARTIAL_OLD_APP_DEGRADED` (`backupRestoreVerified: true`, `oldAppGatewayVerified: true`, `oldAppHasNoInternalGuard: true`, `oldAppLeadsStatus: 200`, `oldDealsStatus: 500`, `reUpgradeInvariantsVerified: true`).
- `npm.cmd --prefix D:\_r09_4c_old_client run build`: **`PASS`** (`6.17s`, 6803 modules).
- Целевая регрессия отката (`061_safe_migration_and_rollback.test.js`, `077_gap07_compatible_rollback.test.js`, `rollbackWriteGuard.test.js`): **`3/3` файла, `9/9` тестов `PASS`** (`6.65s`).

---

## 3. Найденный и исправленный дефект в комплекте отката
- В первом прогоне `app_rollback_060_082_preserve_data.sql` использовал `attempts` вместо `attempt_count` в `call_ai_analyses` (`080`) — исправлено на `attempt_count >= max_attempts` и повторно проверено на PostgreSQL 16.4.
- Для полной проверки `GET /api/deals` на `261018ef` на этапе staging-инициализации требуется полный baseline финансовых таблиц (`deal_payment_schedules`, `payments`, и др.) либо проверка на обезличенной копии production-дампа.
