# GAP-09A: Нагрузочный стенд и отчёт по `N-02` и `A52`

- **Дата:** 2026-12-01
- **Статус `GAP-09A`:** `PARTIAL` (воспроизводимый 2-процессный нагрузочный стенд реализован и проверен unit-тестами, пробный запуск без тестовой PostgreSQL честно вернул `NOT_RUN`, exit code `2`)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `88221ae74674e00845b5fe957132413a54095d9b`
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
В репозитории отсутствуют фактические количественные метрики текущей production-базы (число лидов, задач, коммуникаций, сделок). Поэтому объём в [load-test-gap09-n02.mjs](file:///d:/tozon-crm/server/src/scripts/load-test-gap09-n02.mjs) параметризуется через `LOAD_BASE_LEADS * LOAD_SCALE` (по умолчанию `500 * 2 = 1000` лидов, `4` проекта, `12` пользователей с разными `user_project_access` и `max_active_leads`). До передачи фактического baseline (`--baseline-leads`) флаг `baselineVolumeKnown` равен `false`, и кратность `2x` к production **не объявляется достигнутой**.

---

## 2. Архитектура стенда ([load-test-gap09-n02.mjs](file:///d:/tozon-crm/server/src/scripts/load-test-gap09-n02.mjs))

1. **Изоляция и безопасность:** обязательны `TEST_DATABASE_URL`, `TEST_SUPABASE_URL`, `TEST_SUPABASE_SERVICE_ROLE_KEY`; при обнаружении `yeslzrrcwgcqfxhgbrqk` или отсутствии тестовой БД скрипт завершается с кодом `2` (`NOT_RUN`) без фиктивных замеров.
2. **Два независимых backend-процесса:** запускаются 2 дочерних Node.js-процесса с реальным `server/src/app.js` (`NODE_ENV=test`) на разных портах, подключённых к общей тестовой PostgreSQL + PostgREST. Внешние каналы (`INSTAGRAM_LIVE_SYNC_ENABLED=false`, `MOIZVONKI_ENABLED=false`, `CALL_AI_WORKER_ENABLED=false`, `TELEGRAM_BOT_ENABLED=false`) отключены.
3. **Раздельные фазы:**
   - **Warmup** (`LOAD_WARMUP_MS`, по умолчанию `5000 ms`) — прогрев без смешивания с основным замером.
   - **Measurement** (`LOAD_MEASURE_MS`, по умолчанию `15000 ms`) — измерение `P50 / P95 / P99 / max / RPS / errors / timeouts` раздельно по группам:
     - `list_and_filters` (`GET /api/leads?page=...&limit=25&stage=NEW`);
     - `board_and_columns` (`GET /api/leads/board?perStageLimit=20`);
     - `counters_and_analytics` (`GET /api/leads/stats`, `GET /api/leads/performance`);
     - `updates_polling` (`GET /api/leads/updates?since=...` между процессами);
     - `webhook_to_db` (`POST /api/leads/webhook` с повторами по `idempotency_key`);
     - `distribution_and_writes` (`POST /api/leads/distribution/pool-run-once`);
     - `outbox_background` (`POST /api/outbox/run-once`);
     - `export_separate` (`GET /api/leads/export?format=csv` — отдельно от обычного чтения).
4. **Инварианты корректности (скорость без корректности ≠ `PASS`):**
   - `duplicateWebhookLeads === 0`
   - `accessViolations === 0` (отсутствие лидов чужих проектов у ограниченных менеджеров)
   - `capacityViolations === 0` (отсутствие превышения `max_active_leads`)
   - `outboxDuplicateEffects === 0`
   - `cleanupErrors.length === 0` (удаление всех синтетических записей по `runId` в `finally`)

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

## 4. Фактические результаты пробного запуска (2026-12-01)

- **Среда:** `Windows x64`, `12 CPU`, `16077 MB RAM`, `Node v24.18.0`, Docker Desktop daemon не запущен, `TEST_DATABASE_URL` / `TEST_SUPABASE_URL` не заданы.
- **Unit-тесты стенда ([load_test_gap09_n02.test.js](file:///d:/tozon-crm/server/src/scripts/__tests__/load_test_gap09_n02.test.js)):** `4/4 PASS` (проверены пороги `N-02`, отказ `NOT_RUN` с кодом `2`, блокировка production ref, расчёт `P50/P95/P99`, запрет `PASS` при нарушении инвариантов).
- **Пробный запуск `node server/src/scripts/load-test-gap09-n02.mjs`:**
  - `status`: **`NOT_RUN`**
  - `exitCode`: **`2`**
  - `reason`: `Missing isolated test PostgreSQL + PostgREST configuration (requires TEST_DATABASE_URL, TEST_SUPABASE_URL, TEST_SUPABASE_SERVICE_ROLE_KEY)`
  - Фиктивные замеры не формировались; `P95` и `A52` остаются в статусе `NOT_RUN` до запуска на staging PostgreSQL + PostgREST.
