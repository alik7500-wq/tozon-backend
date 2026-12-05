# R09.4F.3 — Финальная нагрузочная приёмка `N-02` / `A52` на едином staging PostgreSQL 17.6

- **Дата:** 2026-12-06
- **Версии кода:**
  - Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): `9268b9fa254694d68896626f4343544142fc255a`
  - Frontend (`alik7500-wq/tozon-crm`, `a00`): `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Среда и оборудование:** Windows `win32/x64`, Node `v24.18.0`, 12 CPU, 16077 MB RAM; одноразовый Docker-стек `tozon-r09-4a-staging` (`postgres:17.6-alpine`, `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine`).
- **Схема и ограничения:** инициализирована через [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs) (`121` production-функция, `40` production-триггеров включая `guard_vg_cash_document`, `23/23` миграций `060–082`, `tozon_internal.customer_pko_counter`). Внешние отправки и постоянные воркеры выключены; `main` и `production` не изменялись.
- **Сырые JSON-результаты:**
  - API-нагрузка: [r09_4f3_api_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_api_load_result.json)
  - Chromium E2E под нагрузкой: [r09_4f3_browser_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_browser_load_result.json)

---

## 1. Профиль данных (≥ 2x подтверждённого baseline)

Профиль сидинга: `--baseline-leads 100 --scale 3 --projects 4 --managers 20` (`totalLeads = 300`, `benchmarkMode = SCALED_2X_FROM_BASELINE`, `baselineVolumeKnown = true`, `scaleSatisfies2x = true`).

### Существующие значимые таблицы (baseline из read-only среза `yeslzrrcwgcqfxhgbrqk`)

| Таблица | Baseline (prod) | Минимум `2x` | Фактически засеяно (staging) | Покрытие |
|---|---:|---:|---:|---|
| `leads` | 100 | 200 | 300 (+20 в Chromium/API циклах) | **3.0x (≥ 2x)** |
| `tasks` | 62 | 124 | 250 | **4.03x (≥ 2x)** |
| `deals` | 108 | 216 | 216 | **2.0x (≥ 2x)** |
| `lead_assignment_history` | 2 | 4 | ≥ 4 (плюс события распределения под нагрузкой) | **≥ 2x** |
| `user_notifications` | 1204 | 2408 | 2408 (+уведомления outbox под нагрузкой) | **≥ 2x** |
| `projects` | 2 | 4 | 4 | **2.0x (≥ 2x)** |
| `users` | 10 | 20 | 20 | **2.0x (≥ 2x)** |
| `sales_plans` | 3 | 6 | 6 | **2.0x (≥ 2x)** |

### Новые таблицы `060–082` (`NOT_PRESENT` в production на момент среза — прогнозный объём)

- `crm_event_outbox`: прогнозный рабочий буфер под нагрузкой до ~`325` событий за прогон (фактически обработано `outboxDoneCount = 325`, `outboxEffectsCreated = 3031`).
- `user_project_access`: прогнозный объём на `20` сотрудников / `4` проекта (по 1+ записи на не-global менеджеров).
- `lead_distribution_settings`, `crm_outbox_settings`, `crm_roles`: конфигурационные таблицы (`4` проектных правила распределения, `1` запись настроек outbox, системные роли).

---

## 2. API-нагрузка (`2` backend-процесса, `10` параллельных сессий)

- **Warmup:** отдельный, `durationMs = 12204.3 ms` (`--warmup-ms 10000`).
- **Measurement:** `durationMs = 60428.2 ms` (`--measure-ms 60000`, `requestTimeoutMs = 8000`).
- Источник: [r09_4f3_api_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_api_load_result.json).

| Метрика | Count | Errors / Timeouts | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) | Критерий |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `leads_list_page1` | 1527 | 0 / 0 | 25.27 | 74.54 | **116.09** | 165.68 | 220.95 | ≤ 1500 ms (`PASS`) |
| `leads_list_next_cursor` | 117 | 0 / 0 | 1.94 | 105.14 | **183.74** | 227.06 | 231.49 | ≤ 1500 ms (`PASS`) |
| `leads_list_filtered` | 1527 | 0 / 0 | 25.27 | 69.73 | **97.26** | 123.26 | 171.63 | ≤ 1500 ms (`PASS`) |
| `leads_board` | 1527 | 0 / 0 | 25.27 | 78.39 | **163.03** | 227.71 | 296.47 | ≤ 1500 ms (`PASS`) |
| `leads_board_column_more` | 117 | 0 / 0 | 1.94 | 79.90 | **133.35** | 151.34 | 170.53 | ≤ 1500 ms (`PASS`) |
| `lead_card_detail` | 117 | 0 / 0 | 1.94 | 83.26 | **116.72** | 164.30 | 246.63 | ≤ 1500 ms (`PASS`) |
| `leads_stats` | 1527 | 0 / 0 | 25.27 | 69.43 | **102.69** | 152.62 | 235.25 | ≤ 1500 ms (`PASS`) |
| `leads_performance` | 382 | 0 / 0 | 6.32 | 161.05 | **214.75** | 288.49 | 348.84 | ≤ 1500 ms (`PASS`) |
| `updates_event_a_to_b` | 20 | 0 / 0 | 0.33 | 90.39 | **122.19** | 130.84 | 130.84 | API visibility (`PASS`) |
| `webhook_to_db` | 8 | 0 / 0 | 0.13 | 161.03 | 215.12 | 215.12 | 215.12 | 0 ошибок (`PASS`) |
| `distribution_pool_run_once` | 10 | 0 / 0 | 0.17 | 97.21 | 213.39 | 213.39 | 213.39 | 0 ошибок (`PASS`) |
| `outbox_run_once` | 10 | 0 / 0 | 0.17 | 1563.91 | 2233.11 | 2233.11 | 2233.11 | 0 ошибок (`PASS`) |
| `export_separate` | 9 | 0 / 0 | 0.15 | 193.06 | 250.05 | 250.05 | 250.05 | Отдельно (`PASS`) |

### Инварианты корректности
- `duplicateWebhookLeads = 0`
- `webhookResponseMismatches = 0`
- `accessViolations = 0`
- `capacityViolations = 0`
- `outboxDuplicateEffects = 0` (`taskEffectDuplicates = 0`, `notificationDuplicates = 0`, `automationExecutionDuplicates = 0`)
- `distributionAssignedCount = 49`, `outboxDoneCount = 325`, `outboxEffectsCreated = 3031`
- `cleanupErrors = []`

---

## 3. Chromium E2E под нагрузкой (`N = 20`, 2 процесса + 10 фоновых сессий)

Источник: [r09_4f3_browser_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_browser_load_result.json) (`totalLeads = 300`, `sessions = 10`, `observations = 20`, `backgroundLoad.totalRequests = 13578`, `backgroundLoad.errors = 0`).

- **Проверенные экраны в реальном Chromium:**
  - Канбан-доска (`boardViewVerified`): **`true`**
  - Список (`listViewVerified`): **`true`**
  - Карточка лида (`cardOpenVerified`): **`true`**
  - Первая страница истории с проверкой маркеров `R094E_HISTORY_*` в DOM (`historyFirstPageVerified`): **`true`** (`20/20`, `P50 = 239.48 ms`, `P95 = 812.74 ms`, `P99 = 987.72 ms`, `Max = 987.72 ms`, `withinReadSla = true`).
- **Появление сохранённого лида из процесса A в активной странице `/leads` процесса B (`N = 20`):**
  - `P50`: **`5001.78 ms`**
  - `P95`: **`5258.01 ms`**
  - `P99`: **`5589.58 ms`**
  - `Max`: **`5589.58 ms`**
  - `meetsFallbackPollingSla` (`≤ 7000 ms`): **`true`**
  - `meetsPushSla` (`≤ 3000 ms`): **`false`** (на `/leads` используется fallback polling с интервалом `5000 ms`, push-канал отсутствует — условие push `≤ 3000 ms` не заявляется выполненным).
- **Здоровье браузера:** `consoleErrors = []`, `pageErrors = []`, `api5xx = []`.

---

## 4. Очистка, снос стенда и итоговый вердикт

- **Очистка БД:** проверка таблиц в `tozon_staging_test` после завершения обоих прогонов показала `0` строк во всех проверенных таблицах (`leads=0`, `projects=0`, `users=0`, `deals=0`, `tasks=0`, `sales_plans=0`, `user_notifications=0`, `lead_assignment_history=0`, `crm_event_outbox=0`).
- **Удаление стенда:** одноразовый стек и том `tozon-r09-4a-staging` удалены (`docker compose ... down -v`).
- **Итоговый вердикт `N-02` / `A52` на едином staging PostgreSQL 17.6:**
  - **`PASS`** по всем критериям `R09.4F.3`:
    - профиль данных `≥ 2x` подтверждённого baseline по всем 8 существующим таблицам (включая `sales_plans`);
    - чтения API P95 ≤ `1500 ms` (максимальный read P95 = `214.75 ms`, история в DOM P95 = `812.74 ms`);
    - fallback polling в DOM P95 = `5258.01 ms` ≤ `7000 ms` (`N = 20`);
    - `0` нарушений доступа, вместимости, идемпотентности, `0` HTTP-ошибок, таймаутов и ошибок браузера.
  - **`NOT_CLAIMED / NOT_PRESENT`:** push-канал `≤ 3000 ms` для `/leads` (используется fallback polling `5000 ms`).
