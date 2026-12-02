# R09.4A: Подготовка и первичная проверка изолированного staging-контура

- **Дата:** 2026-12-02
- **Статус `R09.4A`:** `PARTIAL` (чистые worktree на контрольных SHA подтвердили воспроизводимость `PASS`; подготовлен изолированный compose/smoke-комплект; запуск одноразового PostgreSQL+PostgREST и smoke-проверка контура — `NOT_RUN`, exit code `2` из-за недоступности демона Docker Desktop и отсутствия локального PostgREST)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** `e7a497cd35af8f6b35cfd15000dd2532ab0fdd51`
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Версии среды:** Windows x64, Node `v24.18.0`, Docker CLI `29.8.0` / Compose `v5.5.1`, локальный `PostgreSQL 16.15` (`postgresql-x64-16`), `postgrest` не установлен.

---

## 1. Воспроизводимость исходников из чистых worktree

Незакоммиченные файлы основного рабочего каталога не удалялись и не перезаписывались. Для проверки создавались временные чистые worktree на контрольных SHA (`D:\_r09_4a_server`, `D:\_r09_4a_client`), после проверки удалены.

- **Влияние `058_marketing_commission_calculation_only.sql` и `rollback_058_...sql`:** diff в основном каталоге — только `+1` пустая строка в конце каждого файла (`git -C server diff`), на результаты `R09.3` не влияет.
- **Влияние `InstagramInboxPage.test.jsx`:** на чистом SHA `3487004` проверено отдельно в `D:\_r09_4a_client`.

| Проверка в чистом worktree | Команда | Результат |
|---|---|---|
| `058` / `059` маркетинг-комиссии (`e7a497c`) | `npx.cmd --prefix D:\_r09_4a_server vitest run --fileParallelism=false src/tests/marketingCommissionsCalcOnly.test.js src/tests/marketingCommissionsPglite.test.js` | **`PASS`** (**2/2 files, 3/3 tests**, `5.97s`) |
| `InstagramInboxPage.test.jsx` (`3487004`) | `npx.cmd --prefix D:\_r09_4a_client vitest run --environment jsdom src/features/instagram/__tests__/InstagramInboxPage.test.jsx` | **`PASS`** (**1/1 file, 11/11 tests**, `5.45s`) |
| Frontend production build (`3487004`) | `npm.cmd --prefix D:\_r09_4a_client run build` | **`PASS`** (`4.29s`, 6808 modules) |

> Остальные падения полного прогона `R09.3`, не перепроверенные отдельно в чистых worktree, не объявляются доказанными существовавшими ошибками сверх уже проверенных в `R09.3`.

---

## 2. Подготовка одноразового PostgreSQL/PostgREST и фактический блокер

Подготовлены файлы изолированного staging-контура (без секретов, на отдельных портах `55432`/`55433` и отдельном volume `tozon_r09_4a_pgdata`):
- [docker-compose.r09-4a.yml](file:///d:/tozon-crm/server/docker-compose.r09-4a.yml) (`postgres:16.4-alpine` + `postgrest/postgrest:v12.2.3`);
- [verify-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4a-staging.mjs) (проверка миграций `060`–`082`, `NOTIFY pgrst, 'reload schema'`, согласованность SQL и PostgREST, auth/list/card, смена этапа + `409`, `outbox/run-once`, положительный `service_role` RPC и запреты `anon`/`authenticated` `401`/`403`, очистка в `finally`).

### Фактическая проверка запуска локальных БД
1. **Docker Desktop:** найден в `C:\Users\User\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe`, запущен, однако демон не поднялся (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`); `Get-Process "*Docker*"` после запуска пуст.
2. **Локальный PostgreSQL / PostgREST:** служба `postgresql-x64-16` (`16.15`) запущена, однако локальный `postgrest` не установлен, а переменные `TEST_DATABASE_URL` / `TEST_SUPABASE_URL` не заданы.
3. **Запуск smoke-скрипта (`node server/src/scripts/verify-r09-4a-staging.mjs`):** **`NOT_RUN`** (`EXIT_CODE=2`, `Missing isolated staging PostgreSQL/PostgREST env...`).

### Конкретное ручное действие пользователя для разблокировки
Запустить **Docker Desktop** в интерактивной сессии (с правами администратора/WSL2) до готовности `docker ps` и выполнить:
```bash
docker compose -p tozon-r09-4a-staging -f server/docker-compose.r09-4a.yml up -d
# затем применить миграции в tozon_staging_test, задать TEST_DATABASE_URL, TEST_SUPABASE_URL,
# TEST_SUPABASE_SERVICE_ROLE_KEY, TEST_SUPABASE_ANON_KEY, TEST_AUTHENTICATED_JWT и запустить:
node server/src/scripts/verify-r09-4a-staging.mjs
```
Альтернатива: предоставить URL и тестовые ключи изолированного staging PostgreSQL + PostgREST.

---

## 3. Оставшиеся блокеры
- Поднятие Docker Desktop / доступ к изолированному PostgreSQL + PostgREST (`R09.4A` smoke, `060`–`082` на реальном PG + `GRANT`/`RLS` + schema cache PostgREST) — **`NOT_RUN`**.
- После разблокировки `R09.4A`: 2-процессные тесты (`GAP-01`, `GAP-02C`, `GAP-07`), нагрузка `N-02`/`A52` (`load-test-gap09-n02.mjs`), защищённая точка отката и разрешённые живые каналы (`A02`, `A49`).
