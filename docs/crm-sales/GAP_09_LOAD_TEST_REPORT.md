# GAP-09A.2: Нагрузочный стенд и отчёт по `N-02` и `A52`

- **Дата:** 2026-12-02
- **Статус `GAP-09A.2`:** `PARTIAL` (стенд согласован с рабочими контрактами `crm_event_outbox`, триггерами `068` и `OutboxWorkerService.runOnce`, усилены unit-тесты `5/5 PASS`; фактический запуск на одноразовой PostgreSQL/PostgREST — `NOT_RUN`, exit code `2`)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `26fa0cca45b76476aa862df79c66def2b649b49d`
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Ограничение среды:** `main`, `production` (`yeslzrrcwgcqfxhgbrqk`) и реальные внешние отправки не изменялись; `PGlite` не используется как доказательство производительности PostgreSQL или конкурентности двух backend-процессов.

---

## 1. Зафиксированные критерии `N-02` и `A52` (из `TOZON_CRM_SALES_COMPLETION_TZ_V1.md`)

| Критерий | Целевое значение | Источник |
|---|---|---|
| Чтение сохранённого списка / карточки / первой страницы истории | `P95` серверного API `<= 1500 ms` (`1,5 с`), без последовательных запросов к поставщику | `N-02` |
| Появление нового сохранённого события на активной странице | `P95 <= 3000 ms` (`3 с`) в push-режиме; fallback polling `<= 7000 ms` (`7 с`) при нормальной сети | `N-02` |
| Подтверждённая исходящая отправка | Локальное отображение сразу после ответа поставщика, без полного повторного чтения истории | `N-02` |
| Неопределённость / таймаут отправки | Конечный статус в пределах таймаута, без бесконечного «Отправка…» и слепых дублей | `N-02` |
| Контрольная нагрузка | Минимум `2` backend-процесса, минимум `10` параллельных пользовательских сессий, объём `2x` к обезличенной копии текущей базы | `N-02` |
| Приёмка `A52` (`P1`) | Выполнение критериев `N-02` либо подтверждённый `BLOCKED`/`FAIL`, без ложного `PASS` | `A52` |

### Явное ограничение по объёму `2x`
В репозитории отсутствуют фактические количественные метрики текущей production-базы. В [load-test-gap09-n02.mjs](file:///d:/tozon-crm/server/src/scripts/load-test-gap09-n02.mjs) параметр `--baseline-leads <N>` реально задаёт базу, от которой умножается `--scale` (`totalLeads = baseLeads * scale`). При отсутствии `--baseline-leads` прогон помечается как `SYNTHETIC_BENCHMARK` (`baselineVolumeKnown: false`), а полная приёмка `N-02`/`A52` остаётся `PARTIAL` (без объявления `PASS`).

---

## 2. Архитектура и согласование контрактов (`GAP-09A.2`)

1. **Реальная интеграция outbox:** используется рабочая таблица `public.crm_event_outbox` (`idempotency_key`, `aggregate_type`, `aggregate_id`, `payload_json`, статус `DONE`); события `LEAD_CREATED`/`COMMUNICATION_LOGGED` создаются штатными SQL-триггерами (`068_outbox_worker_lease_and_controls.sql`) без ручного дублирования; ответ `POST /api/outbox/run-once` разбирается по контракту `{ claimed, done, retried, quarantined, leaseLost, skipped }`; проверяются фактические эффекты и отсутствие дублей в `tasks(event_ref, rule_key)`, `user_notifications(dedupe_key)`, `crm_automation_executions(rule_id, event_key)` и `crm_event_outbox`.
2. **Pre-load contract preflight (`runContractPreflight`):** до нагрузки проверяются вставка каждого типа синтетических данных, триггерная постановка в `crm_event_outbox`, по одному запросу каждого используемого endpoint, один цикл распределения и `outbox/run-once` с проверкой `done > 0` и `status = 'DONE'` в БД, а также очистка по реальной схеме всех таблиц.
3. **Разделение `apiBenchmarkStatus` и `acceptanceStatus`:** полный `acceptanceStatus = 'PASS'` требует `apiBenchmarkStatus === 'PASS'`, `baselineVolumeKnown === true`, `scale >= 2`, `hasBrowserUiLatency === true` (`--browser-ui-verified true`) и `hasHistoryVerification === true` (`--history-verified true`). При `scale=1` или отсутствии браузерного замера UI полная приёмка остаётся `PARTIAL`.
4. **Безопасность и cleanup:** дочерним процессам передаются `TEST_DATABASE_URL`, `TEST_SUPABASE_URL`, `TEST_SUPABASE_KEY`, `TEST_SUPABASE_SERVICE_ROLE_KEY`, `NODE_ENV=test`; нет `process.exit()` до `finally`; ошибки cleanup не подавляются и переводят итог в `FAIL`.

---

## 3. Команды воспроизведения (подготовка, прогрев, измерение, очистка)

```bash
# 1. Проверка логики стенда (unit)
npm --prefix server test -- src/scripts/__tests__/load_test_gap09_n02.test.js

# 2. Полный прогон на изолированной тестовой PostgreSQL + PostgREST (подготовка -> прогрев -> измерение -> очистка)
NODE_ENV=test \
TEST_DATABASE_URL="postgres://..." \
TEST_SUPABASE_URL="http://127.0.0.1:54321" \
TEST_SUPABASE_SERVICE_ROLE_KEY="..." \
node server/src/scripts/load-test-gap09-n02.mjs \
  --base-leads 500 --scale 2 --sessions 10 --backends 2 \
  --warmup-ms 5000 --measure-ms 15000 --out server/load-gap09-result.json
```

---

## 4. Фактические результаты пробного запуска (2026-12-02)

- **Среда:** `Windows x64`, `12 CPU`, `16077 MB RAM`, `Node v24.18.0`.
- **Проверка локальной БД:** Docker Desktop daemon не запущен (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`), CLI `supabase` / `pg_ctl` / `psql` отсутствуют, переменные `TEST_DATABASE_URL` и `TEST_SUPABASE_URL` не заданы.
- **Unit-тесты стенда ([load_test_gap09_n02.test.js](file:///d:/tozon-crm/server/src/scripts/__tests__/load_test_gap09_n02.test.js)):** `5/5 PASS`.
- **Пробный запуск `node server/src/scripts/load-test-gap09-n02.mjs`:**
  - `status`: **`NOT_RUN`**
  - `exitCode`: **`2`**
  - `reason`: `Missing isolated test PostgreSQL + PostgREST configuration (requires TEST_DATABASE_URL, TEST_SUPABASE_URL, TEST_SUPABASE_SERVICE_ROLE_KEY)`
  - Вымышленные замеры не приводились; `apiBenchmarkStatus` и `N-02`/`A52` остаются `NOT_RUN` до запуска на одноразовой PostgreSQL + PostgREST.
