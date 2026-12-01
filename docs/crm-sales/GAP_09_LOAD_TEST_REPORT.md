# GAP-09A.1: Нагрузочный стенд и отчёт по `N-02` и `A52`

- **Дата:** 2026-12-01
- **Статус `GAP-09A.1`:** `PARTIAL` (достоверность стенда исправлена и проверена unit-тестами `4/4 PASS`; пробный запуск без тестовой PostgreSQL/PostgREST честно вернул `NOT_RUN`, exit code `2`)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `a69338cf40e67f3d1605565064c72e878e3d0955`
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

## 2. Архитектура и исправления достоверности (`GAP-09A.1`)

1. **Реальная схема данных:** 9 канонических этапов (`CANONICAL_STAGES` из `leadDomain.js`), подтверждение `SIGNED` синтетическими `buildings` + `units` + `deals(status='SIGNED')`, корректные колонки `lead_communications`, `lead_stage_history`, `tasks`, `crm_outbox_events` без `.catch(() => {})` и с проверкой количества вставленных строк и трекингом ID даже при частичной ошибке.
2. **Изоляция и согласованность:** явная передача `TEST_DATABASE_URL`, `TEST_SUPABASE_URL`, `TEST_SUPABASE_KEY`, `TEST_SUPABASE_SERVICE_ROLE_KEY` и `NODE_ENV=test` дочерним процессам до импорта `connection.js`; проверка согласованности PostgreSQL и PostgREST до старта нагрузки; отсутствие `process.exit()` до завершения `finally` (сначала остановка и ожидание дочерних процессов, затем очистка всех созданных сущностей, включая webhook-лиды, outbox, уведомления).
3. **Раздельные метрики по каждому обязательному endpoint:** `leads_list_page1`, `leads_list_next_cursor` (через `nextCursor`), `leads_list_filtered`, `leads_board`, `leads_board_column_more` (догрузка колонки по `nextCursor`), `lead_card_detail`, `leads_stats`, `leads_performance`, `updates_event_a_to_b` (запись уникального лида через процесс A и измерение появления именно этого `leadId` в `/api/leads/updates` через процесс B; отдельно отмечено, что замер задержки до UI выполняется только в реальном браузере), `webhook_to_db`, `distribution_pool_run_once` (`ignore_enabled: true`), `outbox_run_once` (`ignore_enabled: true`) и `export_separate`.
4. **Инварианты корректности (скорость без корректности ≠ `PASS`):**
   - `duplicateWebhookLeads === 0` и `webhookResponseMismatches === 0` (проверка обоих ответов webhook и ровно одного лида в БД);
   - `accessViolations === 0` (проверка scope на списке и доске);
   - `capacityViolations === 0` (канонический SQL-подсчёт из миграции `072` с исключением `LOST`/`SIGNED` и `deals.status='SIGNED'`);
   - `outboxDuplicateEffects === 0` (проверка по фактическим записям `crm_outbox_events` в БД);
   - `distributionAssignedCount > 0` и `outboxProcessedCount > 0` (воркеры реально обработали события, а не вернули `skipped`);
   - `cleanupErrors.length === 0` (ошибки очистки не подавляются).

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
