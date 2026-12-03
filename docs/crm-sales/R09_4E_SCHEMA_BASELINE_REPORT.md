# R09.4E / R09.4E.1 — Актуализация baseline production, сверка схемы и браузерная проверка истории

**Дата:** 2026-12-03 / 2026-12-04  
**Версии кода:**
- Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): база `4338e4b8a0e9954f95a1016f2c89041c53f9f776`, финальный SHA браузерной проверки истории `0abaa56`
- Frontend (`alik7500-wq/tozon-crm`, `a00`): `34870040106d21a26a7b5c03bb62190c31fe0381`

---

## 1. Подтверждённый read-only baseline production

- **Источник:** `Supabase SQL connector`, проект `yeslzrrcwgcqfxhgbrqk`
- **`captured_at`:** `2026-12-03T18:48:08.845673Z`
- **Production PostgreSQL:** `17.6`
- **Бизнес-строки, ПДн и токены:** не выгружались; изменения в production не вносились.

| Сущность | Тип | Фактический объём в production | Профиль `2x` / прогноз |
|---|---|---:|---:|
| `leads` | Существующая таблица | `100` | `200` (`2x`) |
| `tasks` | Существующая таблица | `62` | `124` (`2x`) |
| `deals` | Существующая таблица | `108` | `216` (`2x`) |
| `lead_assignment_history` | Существующая таблица | `2` | `4` (`2x`) |
| `user_notifications` | Существующая таблица | `1204` | `2408` (`2x`) |
| `projects` | Существующая таблица | `2` | `4` (`2x`) |
| `users` | Существующая таблица | `10` | `20` (`2x`) |
| `sales_plans` | Существующая таблица | `3` | `6` (`2x`) |
| `contacts` | Новая таблица (`060`) | `NOT_PRESENT` | `200` *(прогнозный синтетический объём)* |
| `lead_communications` | Новая таблица (`060`) | `NOT_PRESENT` | `240` *(прогнозный синтетический объём)* |
| `lead_stage_history` | Новая таблица (`060`) | `NOT_PRESENT` | `400` *(прогнозный синтетический объём)* |
| `crm_event_outbox` | Новая таблица (`060`) | `NOT_PRESENT` | `300` *(прогнозный синтетический объём)* |
| `crm_outbox_settings` | Новая таблица (`068`) | `NOT_PRESENT` | `1` *(прогнозный синтетический объём)* |
| `crm_automation_rules` | Новая таблица (`060`) | `NOT_PRESENT` | `12` *(прогнозный синтетический объём)* |
| `crm_automation_executions` | Новая таблица (`060`) | `NOT_PRESENT` | `200` *(прогнозный синтетический объём)* |
| `user_project_access` | Новая таблица (`066`) | `NOT_PRESENT` | `18` *(прогнозный синтетический объём)* |
| `call_ai_analyses` | Новая таблица (`060`) | `NOT_PRESENT` | `60` *(прогнозный синтетический объём)* |
| `crm_instagram_send_operations` | Новая таблица (`067`) | `NOT_PRESENT` | `40` *(прогнозный синтетический объём)* |
| `contact_merge_audit` | Новая таблица (`075`) | `NOT_PRESENT` | `10` *(прогнозный синтетический объём)* |
| `call_ai_settings` | Новая таблица (`080`) | `NOT_PRESENT` | `1` *(прогнозный синтетический объём)* |

Профиль сохранён в [r09_4e_baseline_profile.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4e_baseline_profile.json). Прогнозные объёмы новых таблиц (`NOT_PRESENT` в production) выделены отдельно в `projectedSyntheticVolumeForNewTables` и не называются `production baseline`.

---

## 2. Доступ к структуре production и SQL-пакет каталогов

- В локальной среде агента отсутствует прямой read-only PG-коннектор (в `server/.env` только `anon`-ключ, возвращающий `HTTP 401`, `supabase` CLI отсутствует).
- Для получения типов, defaults, ограничений (`pg_constraint`), индексов (`pg_indexes`), триггеров (`information_schema.triggers`), функций (`pg_proc`), RLS (`pg_class`, `pg_policies`), `BYPASSRLS` (`pg_roles`) и `GRANT` (`role_table_grants`, `routine_privileges`) без выгрузки бизнес-строк подготовлен read-only SQL-пакет: [r09_4e_1_prod_catalog_queries.sql](file:///d:/tozon-crm/server/docs/crm-sales/r09_4e_1_prod_catalog_queries.sql).
- **`production_schema_parity`:** **`NOT_VERIFIED`** (сохраняется до выполнения каталожных запросов через Supabase SQL connector и фактической сверки с `init-r09-4a-staging.mjs`).

---

## 3. Сравнение со staging-контуром и фактические имена объектов `060–082`

### 3.1 Фактические объекты миграций `060–082`
- **Таблицы:** `contacts` (`060`), `lead_communications` (`060`), `lead_stage_history` (`060`), `crm_event_outbox` (`060`), `crm_automation_rules` (`060`), `crm_automation_executions` (`060`), `call_ai_analyses` (`060`), `user_project_access` (`066`), `crm_instagram_send_operations` (`067`), `crm_outbox_settings` (`068`), `contact_merge_audit` (`075`), `call_ai_settings` (`080`).
- **Функции:** `fn_assign_lead_atomic` (`060`, `072`, `073`), `fn_update_lead_stage_atomic` (`062`, `063`), `fn_query_leads_unified` (`064`, `065`), `fn_instagram_send_claim` (`067`), `fn_claim_outbox_batch`, `fn_complete_outbox_event`, `fn_trg_leads_enqueue_outbox`, `fn_trg_lead_assignment_enqueue_outbox`, `fn_trg_lead_comm_enqueue_outbox` (`068`), `fn_apply_outbox_effect`, `fn_set_user_project_access`, `fn_outbox_diagnostics`, `fn_outbox_preview_cutoff` (`069`, `070`), `fn_select_and_assign_lead_atomic`, `fn_run_lead_pool_batch` (`071`–`074`), `fn_merge_contacts_atomic`, `fn_resolve_active_contact`, `fn_compute_contact_merge_preview_hash`, `fn_resolve_or_create_active_contact`, `fn_resolve_active_contact_result`, `fn_resolve_or_create_active_contact_result` (`075`–`078`), `fn_claim_call_ai_batch`, `fn_save_call_ai_intermediate`, `fn_complete_call_ai_analysis`, `fn_renew_call_ai_lease`, `fn_confirm_call_ai_task` (`080`–`082`).

### 3.2 Расхождения вручную созданной базовой схемы (`init-r09-4a-staging.mjs`)
1. В `R09.4D` в `init-r09-4a-staging.mjs` додобавлены отсутствовавшие pre-060 объекты: `deals.cancelled_at`, `deals.cancellation_reason`, `tasks.completed_at`, `tasks.created_at`, `leads.lost_reason_code`, `dictionaries`, `crm_user_presence`, `crm_activity_events`.
2. В `init-r09-4a-staging.mjs` отсутствует таблица `sales_plans` (в production `sales_plans = 3`). `ManagerPerformanceService` обрабатывает `404` fallback без падения `500`, но для полной сверки миграций/отката и `2x` нагрузки (`6` планов) требуется DDL `sales_plans` из production.
3. В `init-r09-4a-staging.mjs` заданы `ALTER ROLE service_role WITH BYPASSRLS`, `GRANT ALL ON public.dictionaries, public.crm_user_presence, public.crm_activity_events TO service_role` и `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role`. В управляемом Supabase `service_role` имеет `BYPASSRLS`; при миграции и откате это необходимо для серверных воркеров при сохранении закрытых `anon`/`authenticated`.

---

## 4. Браузерная проверка истории в реальном Chromium (`R09.4E.1`)

Источник: [r09_4e_browser_history_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4e_browser_history_result.json) (SHA `0abaa56`, `TEST_DATABASE_URL`, `--total-leads 200` [`2x` от `leads=100`], `10` фоновых сессий, `2` backend-процесса, `Playwright` headless Chromium).

- **Канонический этап:** использован канонический этап `IN_PROGRESS` (вместо неканонического `CONTACTED`), запись добавлялась в `lead_status_history` (`comment`) и `lead_stage_history` (`reason`) с проверкой реального содержимого в DOM вкладки `История` (`ИСТОРИЯ НАЗНАЧЕНИЯ И ДВИЖЕНИЯ ЛИДА` + уникальный маркер).
- **Серия измерений истории (`historyLoad`, `N = 12`):**
  - `count`: **`12`**, `errors`: **`0`**, `timeouts`: **`0`**
  - Наблюдения (ms): `298.02`, `227.74`, `275.52`, `206.55`, `543.76`, `193.62`, `263.33`, `126.69`, `238.98`, `126.92`, `286.94`, `250.82`
  - **`P50`:** **`238.98 ms`**
  - **`P95`:** **`543.76 ms`** (≤ 1500 ms: `withinReadSla = true`)
  - **`P99` / `Max`:** **`543.76 ms`**
  - `sampleMarkersVerifiedCount`: `12`
- **Серия появления нового лида в DOM `/leads` (`uiAppearLatency`, `N = 12`):**
  - `P50 = 5102.79 ms`, `P95 = 5806.58 ms`, `P99/Max = 5806.58 ms` (`meetsFallbackPollingSla = true` ≤ 7000 ms).
- **Фоновая нагрузка и здоровье браузера:**
  - `backgroundLoad`: `sessions = 10`, `totalRequests = 6497`, **`errors = 0`**
  - `consoleErrors = []`, `pageErrors = []`, `api5xx = []`
- **Очистка:** `leftover_leads = 0`, `leftover_users = 0`, `leftover_projects = 0`; Docker-стек `tozon-r09-4a-staging` остановлен с `down -v`, временные worktree удалены.

---

## 5. Готовность миграций, отката и повторной нагрузки

- **Миграции (`038..082`) и откат (`R09.4C.1`):** локально проверены, но финальный статус `production_schema_parity` остаётся **`NOT_VERIFIED`** до выполнения [r09_4e_1_prod_catalog_queries.sql](file:///d:/tozon-crm/server/docs/crm-sales/r09_4e_1_prod_catalog_queries.sql) через Supabase SQL connector.
- **Повторная полная `2x`-нагрузка (`N-02` / `A52`):** готова к выполнению после получения DDL базовых таблиц (включая `sales_plans`) и сверки каталогов.
