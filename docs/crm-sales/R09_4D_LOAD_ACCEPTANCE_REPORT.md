# R09.4D — Нагрузочный прогон TOZON CRM и браузерные измерения (`N-02` / `A52`)

**Дата:** 2026-12-03  
**Версии кода (единый финальный SHA для всех замеров):**
- Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): `a5b75d7f1064191644b694fc2d73e67609a2f085` (чистый worktree `D:\_r09_4d_server`, база `75220f211c3a2ed30d56f1c7170dd59a1bee4f09`)
- Frontend (`alik7500-wq/tozon-crm`, `a00`): `34870040106d21a26a7b5c03bb62190c31fe0381` (чистый worktree `D:\_r09_4d_client`)

---

## 1. Стендовая конфигурация и ограничения достоверности

- **Изолированный контур (`tozon-r09-4a-staging`):** `postgres:16.4-alpine` (`127.0.0.1:55432`, БД `tozon_staging_test`), `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine` (`/rest/v1` gateway на `127.0.0.1:55433`).
- **Схема и миграции:** `init-r09-4a-staging.mjs` + `30` отслеживаемых миграций (`038`, `043`, `046`, `047`, `050`–`052`, `060`–`082`).
- **Оборудование:** Windows `win32/x64`, Node `v24.18.0`, 12 CPU, 16077 MB RAM.
- **Процессы и сессии:** `2` реальных backend-процесса (`--backend-worker` поверх `app.js`, `NODE_ENV=test`), `10` параллельных пользовательских сессий; внешние интеграции (`Instagram`, `Moizvonki`, `Call AI`, `Telegram`, `SMS`) выключены; все данные синтетические.
- **Режим объёма данных:** **`SYNTHETIC_BENCHMARK`** (`totalLeads = 1000`, `4` проекта, `12` пользователей, `250` задач, `120` коммуникаций, `120` записей истории этапов, `SIGNED`-сделки с синтетическими `units`). Фактическая production-база сравнения в репозитории отсутствует (`baselineVolumeKnown = false`), поэтому условие `2x` к production-объёму **не заявляется**.
- **`production_schema_parity`:** **`NOT_VERIFIED`** (в репозитории нет канонического schema dump production; при запуске на staging были дополнены pre-060 колонки/таблицы в `init-r09-4a-staging.mjs`: `deals.cancelled_at`, `deals.cancellation_reason`, `tasks.completed_at`, `tasks.created_at`, `leads.lost_reason_code`, `dictionaries`, `crm_user_presence`, `crm_activity_events`, а также `BYPASSRLS` для `service_role`).

---

## 2. Исправления, выполненные до финального замера

1. `load-test-gap09-n02.mjs`:
   - Убрана несуществующая колонка `users.max_active_leads`; лимит нагрузки менеджеров теперь задаётся в `lead_distribution_settings.max_open_leads_per_rep` по каждому тестовому проекту и очищается в `cleanupSyntheticDataset`.
   - Исправлена блокировка Windows pipe (64 КБ) на `child.stdout` в `spawnBackendProcess` (`child.stdout?.resume()`).
2. `init-r09-4a-staging.mjs`:
   - Добавлены недостающие pre-060 поля и таблицы, выявленные `runContractPreflight` (`GET /api/leads/performance` HTTP 500) и реальным браузером (`/api/dictionaries` HTTP 500, `/api/auth/activity/*` HTTP 503), а также `ALTER ROLE service_role WITH BYPASSRLS`.
3. `verify-r09-4d-browser-load.mjs`:
   - Добавлен воспроизводимый headless Chromium (Playwright) замер появления нового лида в DOM активного `/leads` под 2 backend-процессами и 10 фоновыми API-сессиями (`N = 12` наблюдений), с проверкой списка, канбан-доски и открытия карточки лида.

---

## 3. Результаты API-нагрузки (`API_BENCHMARK`, 2 процесса + 10 сессий)

Источник: [r09_4d_api_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4d_api_load_result.json) (`--warmup-ms 5000 --measure-ms 25000`, `durationMs = 25570.0 ms`, `backendSha = a5b75d7f1064191644b694fc2d73e67609a2f085`).

| Метрика | Count | Errors / Timeouts | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) | Порог N-02 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `leads_list_page1` | 365 | 0 / 0 | 14.27 | 104.27 | **170.34** | 209.88 | 267.20 | ≤ 1500 ms |
| `leads_list_next_cursor` | 365 | 0 / 0 | 14.27 | 104.47 | **173.91** | 211.67 | 267.39 | ≤ 1500 ms |
| `leads_list_filtered` | 365 | 0 / 0 | 14.27 | 93.45 | **145.34** | 186.91 | 217.65 | ≤ 1500 ms |
| `leads_board` | 365 | 0 / 0 | 14.27 | 138.56 | **282.37** | 331.81 | 420.91 | ≤ 1500 ms |
| `leads_board_column_more` | 28 | 0 / 0 | 1.10 | 113.78 | **179.54** | 226.13 | 226.13 | ≤ 1500 ms |
| `lead_card_detail` | 28 | 0 / 0 | 1.10 | 112.61 | **143.84** | 155.74 | 155.74 | ≤ 1500 ms |
| `leads_stats` | 365 | 0 / 0 | 14.27 | 89.31 | **157.53** | 186.06 | 239.11 | ≤ 1500 ms |
| `leads_performance` | 92 | 0 / 0 | 3.60 | 223.28 | **335.40** | 380.33 | 380.33 | ≤ 1500 ms |
| `updates_event_a_to_b` (API) | 4 | 0 / 0 | 0.16 | 264.58 | **291.81** | 291.81 | 291.81 | API polling visibility |
| `webhook_to_db` | 4 | 0 / 0 | 0.16 | 209.76 | 221.55 | 221.55 | 221.55 | — |
| `distribution_pool_run_once` | 4 | 0 / 0 | 0.16 | 238.91 | 347.20 | 347.20 | 347.20 | — |
| `outbox_run_once` | 4 | 0 / 0 | 0.16 | 2217.83 | 2305.56 | 2305.56 | 2305.56 | — |
| `export_separate` | 3 | 0 / 0 | 0.12 | 793.37 | 910.49 | 910.49 | 910.49 | Отдельно от UI |

**Инварианты корректности (`a5b75d7`):**
- `duplicateWebhookLeads`: `0`
- `webhookResponseMismatches`: `0`
- `accessViolations`: `0`
- `capacityViolations`: `0`
- `outboxDuplicateEffects`: `0` (`taskEffectDuplicates = 0`, `notificationDuplicates = 0`, `automationExecutionDuplicates = 0`)
- `distributionAssignedCount`: `121`
- `outboxDoneCount`: `125`
- `outboxEffectsCreated`: `285`
- `cleanupErrors`: `[]`

---

## 4. Браузерные измерения в реальном Chromium (`N = 12` под 2 процессами + 10 сессиями)

Источник: [r09_4d_browser_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4d_browser_load_result.json) (Playwright headless Chromium, Vite `D:\_r09_4d_client` → Process B, запись `POST /api/leads` → Process A, `10` фоновых сессий выполнили `5276` запросов с `0` ошибками).

- **Задержка появления нового лида в DOM активного `/leads` (Process A → Process B UI):**
  - Наблюдения (`12` шт., ms): `5727.81`, `5457.81`, `5227.75`, `5301.97`, `5362.11`, `5317.35`, `5068.93`, `5156.45`, `5237.80`, `4941.99`, `5157.55`, `5001.35`
  - **`P50`:** **`5227.75 ms`**
  - **`P95`:** **`5727.81 ms`**
  - **`P99`:** **`5727.81 ms`**
  - **`Max`:** **`5727.81 ms`**
  - Соответствие порогам `N-02`:
    - Push (`≤ 3000 ms`): **`false`** (`LeadsPage.jsx` использует polling с интервалом `5000 ms`, push-транспорт для `/leads` не используется).
    - Fallback polling (`≤ 7000 ms`): **`true`** (`5727.81 ms ≤ 7000 ms`).
- **Проверенные экраны под нагрузкой:**
  - Канбан-доска `/leads`: `true` (`boardViewVerified`)
  - Список `/leads`: `true` (`listViewVerified`)
  - Открытие карточки лида (первая страница карточки/деталей): `true` (`cardFirstPageVerified`)
- **Состояние браузера:** `consoleErrors = []`, `pageErrors = []`, `api5xx = []`.

---

## 5. Проверка unit-тестов, очистки и итоговый вердикт `N-02` / `A52`

- `npm.cmd --prefix server test -- src/scripts/__tests__/load_test_gap09_n02.test.js`: **`5/5 PASS`**.
- Очистка staging-БД проверена: `leftover_leads = 0`, `leftover_users = 0`, `leftover_projects = 0`; Docker-стек `tozon-r09-4a-staging` остановлен с `down -v`; временные worktree `D:\_r09_4d_server` и `D:\_r09_4d_client` удалены.
- **Итоговый статус `N-02` / `A52`:** **`PARTIAL`**:
  - Локальный `SYNTHETIC_BENCHMARK` (`1000` лидов, 2 backend-процесса, 10 сессий) и браузерные DOM-замеры (`N = 12`, fallback polling P95 = `5727.81 ms ≤ 7000 ms`) — **`PASS`**.
  - Полная приёмка остаётся **`PARTIAL`** по двум честным причинам: неизвестен фактический объём production-данных для доказательства `2x` (`baselineVolumeKnown = false`), а также `production_schema_parity = NOT_VERIFIED` и отсутствие push-транспорта `≤ 3000 ms` для `/leads` (используется fallback polling `5s`).
