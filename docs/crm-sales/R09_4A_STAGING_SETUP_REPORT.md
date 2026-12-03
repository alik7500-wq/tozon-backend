# R09.4A.1: Подготовка и фактический запуск локального staging-контура

- **Дата:** 2026-12-03
- **Статус `R09.4A` / `R09.4A.1`:** **`PASS`** (локальный одноразовый Docker-контур `PostgreSQL 16.4` + `PostgREST v12.2.3` + `nginx /rest/v1` поднят, инициализирована схема с миграциями `038`, `043`, `046`, `047`, `050`–`052`, `060`–`082`, выполнен полный smoke-прогон и очистка без ошибок)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `663a2d4c2916aad7e86162d509c5fe23d0623ed6`
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Версии среды:** Windows x64, Node `v24.18.0`, Docker `29.8.0`, Docker Compose `v5.5.1`, образы `postgres:16.4-alpine`, `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine`.

---

## 1. Состав изолированного контура (отдельный compose-проект `tozon-r09-4a-staging`)

- [docker-compose.r09-4a.yml](file:///d:/tozon-crm/server/docker-compose.r09-4a.yml):
  - `postgres:16.4-alpine` (`127.0.0.1:55432`, отдельный volume `tozon_r09_4a_pgdata`);
  - `postgrest/postgrest:v12.2.3`;
  - `nginx:1.27-alpine` ([nginx.r09-4a-pgrst.conf](file:///d:/tozon-crm/server/nginx.r09-4a-pgrst.conf), `127.0.0.1:55433`, шлюз `/rest/v1/` -> `/` для полной совместимости с `@supabase/supabase-js`).
- [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs):
  - создаёт роли `anon`, `authenticated`, `service_role`;
  - создаёт базовые таблицы PostgreSQL (`users` включая `permissions`, `projects`, `buildings`, `units`, `leads` включая `lost_reason`, `deals`, `tasks`, `lead_notes`, `lead_assignment_history`, `lead_distribution_settings`);
  - применяет в точном порядке `30` миграций (`038`, `043`, `046`, `047`, `050`–`052`, `060`–`082`);
  - обновляет schema cache (`NOTIFY pgrst, 'reload schema'`) и дожидается ответа `/rest/v1/projects`.
- [verify-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4a-staging.mjs):
  - проверяет 6 ключевых RPC из `060`–`082` (включая фактическое имя `fn_update_lead_stage_atomic`);
  - сверяет одинаковость данных через прямой SQL и `/rest/v1/projects`;
  - запускает `server/src/app.js` в `NODE_ENV=test` (внешние Meta/SMS/Telegram/Moizvonki/OpenAI отключены);
  - проверяет `/api/auth/me`, `/api/leads`, `/api/leads/:id`, `PATCH /api/leads/:id/status` с полем `version` (`200`) и конфликт устаревшей версии (`409`);
  - проверяет `POST /api/outbox/run-once` (`ignore_enabled: true`) и фактические эффекты в `tasks` и `user_notifications`;
  - проверяет PostgREST `/rest/v1/rpc/fn_claim_outbox_batch` с `p_worker_id`: `service_role` (`200/204`) и запреты для валидных тестовых JWT `anon` / `authenticated` (`401/403`);
  - выводит `PASS` только после очистки без ошибок (`cleanupErrors: []`).

---

## 2. Команды воспроизведения и фактический результат запуска (2026-12-03)

```bash
# 1. Поднятие изолированного staging-контура
docker compose -p tozon-r09-4a-staging -f server/docker-compose.r09-4a.yml up -d

# 2. Инициализация ролей, базовой схемы, миграций 038..082 и schema cache PostgREST
node server/src/scripts/init-r09-4a-staging.mjs

# 3. Smoke-проверка (с передачей TEST_DATABASE_URL, TEST_SUPABASE_URL и тестовых JWT в памяти)
node server/src/scripts/verify-r09-4a-staging.mjs

# 4. Остановка и удаление одноразового контура и тома
docker compose -p tozon-r09-4a-staging -f server/docker-compose.r09-4a.yml down -v
```

### Фактический вывод `verify-r09-4a-staging.mjs`
```json
{
  "status": "PASS",
  "cleanupErrors": [],
  "runId": "c623b6dd",
  "fnCount": 6,
  "stageConflictVerified": true,
  "outboxDone": 2,
  "tasksCreated": 1,
  "notificationsCreated": 2
}
```

---

## 3. Оставшиеся задачи (`R09.4B` / `R09.5`)
- 2-процессные тесты конкурентности (`verify-gap01-two-process-pg.mjs`, `verify-gap02c-call-ai-pg.mjs`, `verify-gap07-rollback-pg.mjs`) — **`NOT_RUN`** (готовы к запуску на этом же staging-контуре).
- Нагрузка `N-02` / `A52` (`load-test-gap09-n02.mjs`) и браузерный замер задержки UI — **`NOT_RUN`**.
- Защищённая точка отката (`261018ef` + `27371824`) и живые каналы (`A02`, `A49`) — **`NOT_RUN` / `BLOCKED`**.
