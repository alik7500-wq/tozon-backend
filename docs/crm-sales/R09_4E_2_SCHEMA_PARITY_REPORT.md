# R09.4E.2 — Сверка фактической production-схемы и проверка применимости миграций `060–082` на PostgreSQL 17.6

**Дата:** 2026-12-05  
**Версии кода:**
- Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): база `4893fbd942067a65e895dec39adc10472003545f`
- Входной каталог: [TOZON_R09_4E_Production_Catalog_2026-12-04.json](file:///d:/tozon-crm/server/docs/crm-sales/TOZON_R09_4E_Production_Catalog_2026-12-04.json)
  - `project_id`: `yeslzrrcwgcqfxhgbrqk`
  - `captured_at`: `2026-12-03 19:18:34.921534+00`
  - `postgres_version`: `17.6` (`database_name = postgres`)
  - Состав снимка: `columns` (`1214`), `constraints` (`641`), `indexes` (`336`), `triggers` (`40`), `functions` (`104`), `rls` (`174`), `policies` (`20`), `roles` (`4`), `effective_table_privileges` (`112`), `default_privileges` (`6`).

> **Важное ограничение снимка:** это снимок системных каталогов, а **не восстанавливаемый `pg_dump`**. Тела функций и триггерных функций (`pg_get_functiondef`) в нём отсутствуют и в данной работе **не угадывались**.

---

## 1. Сравнение с `init-r09-4a-staging.mjs` и влияние расхождений

Все таблицы, используемые `init-r09-4a-staging.mjs` + `038–052` (а также `sales_plans`), присутствуют в production (`113` базовых таблиц/представлений). Новые таблицы миграций `060–082` (`contacts`, `lead_communications`, `lead_stage_history`, `crm_event_outbox`, `crm_outbox_settings`, `crm_automation_rules`, `crm_automation_executions`, `call_ai_analyses`, `user_project_access`, `crm_instagram_send_operations`, `contact_merge_audit`, `call_ai_settings`) в production отсутствуют (ожидаемо).

### Ключевые исходные расхождения базовой схемы

1. **`units` (критическое расхождение структуры):**
   - В production отсутствуют колонки `building_id`, `floor`, `area_sqm`, которые были добавлены в `init-r09-4a-staging.mjs`. В production `units.floor_id` и `units.price_per_m2_minor` имеют `NOT NULL`, связь с корпусом идёт строго через `units.floor_id → floors.section_id → sections.building_id → buildings.project_id`, а также присутствуют `layout_type_id`, `position_on_floor`, `manual_total_price_minor`, `block_reason`, `updated_at`, `archived_at`.
   - **Какие ошибки скрывало:** `load-test-gap09-n02.mjs` вставлял `INSERT INTO public.units (building_id, unit_number, floor, rooms, area_sqm, status)` — это проходило на staging, но упало бы на реальной production-схеме.
2. **`users` и `crm_roles`:**
   - В production `users.role` имеет внешний ключ `users_role_fkey REFERENCES crm_roles(code)`, `email` и `password_hash` имеют `NOT NULL`, `role` не имеет `DEFAULT`, `is_sales_rep` имеет `DEFAULT false` (в staging `DEFAULT true`), `id` имеет тип `integer` (`int4`, в staging `bigint`), `created_at`/`updated_at` — `text` без `DEFAULT`.
   - **Какие ошибки скрывало:** вставка тестовых пользователей без `crm_roles`, без `email`/`password_hash` или с несуществующей ролью.
3. **`projects`, `buildings`, `sections`, `floors`:**
   - В production: `projects.code/developer_name/address` (`NOT NULL`), `buildings.code` и `buildings.updated_at` (`NOT NULL`, нет `DEFAULT`), `floors.name` (`NOT NULL`), дополнительные колонки (`buildings.footprint_area_m2_x100`, `buildings.gross_floor_area_m2_x100`, `sections.code/sort_order`, `floors.sort_order`), `id` типа `integer`, `created_at`/`updated_at` типа `text` без `DEFAULT`.
   - **Какие ошибки скрывало:** сидинг `projects`/`buildings` без `code`/`updated_at` в `load-test-gap09-n02.mjs` на production-структуре сразу падает с `23502` (`null value in column "code" of relation "buildings" violates not-null constraint` — подтверждено запуском на локальной PG 17.6 копии).
4. **`leads`:**
   - В staging присутствовала лишняя колонка `lost_reason_code`, отсутствовали `passport_issued_by`, `passport_issue_date`, `birth_date`, `registration_address`, `desired_rooms`, `sms_language`, отличались `phone` (`NOT NULL`/nullable), `source`/`created_at`/`updated_at` defaults и `integer` типы ID/FK.
5. **`tasks`:**
   - В staging до `060` уже были `due_at`, `due_date_only`, `timezone`, отсутствовали `client_name`, `phone`, `project_name`, `unit_number`, `updated_at`, а `due_date`/`priority` в production имеют `NOT NULL`.
6. **`payments` и `deals`:**
   - В production `payments` содержит `20` дополнительных колонок (`schedule_id`, `method`, `reference`, `comment`, `created_by_user_id`, `payer_name`, `cash_desk_id`, `transfer_id`, `void_*`, `operation_type`, `amount_tjs`, `amount_usd`, `exchange_rate`, `idempotency_key`, `conversion_id`, `settlement_method`, `document_number`, `customer_pko_number`), `currency DEFAULT 'USD'`, `status varchar DEFAULT 'ACTIVE'`.
   - `deals` имеет внешние ключи на `marketing_partners(id)` и `expenses(id)`.
7. **`dictionaries`, `crm_user_presence`, `crm_activity_events`, `sales_plans`:**
   - `dictionaries.id` в production имеет тип `uuid DEFAULT gen_random_uuid()` (в staging `bigint`) и колонку `is_system`.
   - `crm_user_presence` имеет `last_login_at`; `crm_activity_events` имеет `NOT NULL` на `actor_name`, `actor_role`, `kind`, `resource`, `summary`, `outcome`, `changed_fields DEFAULT '[]'::jsonb`.
   - `sales_plans` отсутствовала в `init-r09-4a-staging.mjs`.
8. **Роли, RLS и открытые права `anon`/`authenticated` в production:**
   - `roles` подтверждает: `service_role` имеет `rolbypassrls = true` (совпадает с `init-r09-4a-staging.mjs` после `R09.4D`).
   - В production **`28` таблиц** имеют открытые права для `anon`/`authenticated` и/или отключённый RLS (включая `users`, `leads`, `deals`, `payments`, `units`, `buildings`, `sections`, `floors`, `projects`, `lead_notes`, `deal_payment_schedules`, `dictionaries`), а `update_deal_atomic` и `guard_vg_deal_reassignment` имеют `EXECUTE` для `PUBLIC`/`anon`/`authenticated`.

---

## 2. Локальная базовая структура на PostgreSQL 17.6 и источник DDL

- В изолированном контейнере `postgres:17.6-alpine` (`PostgreSQL 17.6`) создана БД `prod_replica_pre060` по точному каталогу `TOZON_R09_4E_Production_Catalog_2026-12-04.json`:
  - Восстановлены `25` взаимосвязанных базовых таблиц (`crm_roles`, `users`, `projects`, `buildings`, `sections`, `floors`, `layout_types`, `units`, `leads`, `marketing_partners`, `expenses`, `deals`, `deal_payment_schedules`, `dictionaries`, `payments`, `tasks`, `lead_notes`, `lead_assignment_history`, `lead_status_history`, `lead_interested_units`, `lead_distribution_settings`, `user_notifications`, `sales_plans`, `crm_user_presence`, `crm_activity_events`) со всеми точными типами, `NOT NULL`, `DEFAULT`, `PK`/`UNIQUE`/`CHECK`/`FK`, индексами, RLS, политиками и точными привилегиями `anon`/`authenticated`/`service_role` (включая воспроизведение открытых прав pre-060 только локально).
  - Бизнес-данные production не копировались.

---

## 3. Результаты применения миграций `060–082` и проверок

- **Применение цепочки `060–082`:** все **`23` миграции (`060`–`082`)** применились к `prod_replica_pre060` с результатом **`OK`** (`0` ошибок).
- **Синтетические данные под реальными ограничениями + атомарные операции:**
  - `fn_set_user_project_access`: `ok = true`
  - `fn_assign_lead_atomic`: `success = true`, `status = ASSIGNED`, `version = 2`
  - `fn_update_lead_stage_atomic` (`NEW → IN_PROGRESS`): `success = true`, `status = UPDATED`, `version = 3`
  - `fn_claim_outbox_batch`: захвачено `3` события outbox, автоматически поставленные триггерами `068`.
- **Проверка привилегий после `060–082`:**
  - Новых публичных/`anon`/`authenticated` прав на таблицы: **`[]` (0)**.
  - Открытые `SECURITY DEFINER` функции для `PUBLIC`: только 3 триггерные функции из `068` (`fn_trg_leads_enqueue_outbox`, `fn_trg_lead_assignment_enqueue_outbox`, `fn_trg_lead_comm_enqueue_outbox`; напрямую через PostgREST `/rpc/` триггерные функции не вызываются, пользовательские RPC закрыты).
- **Целевая регрессия Vitest:** `3` файла / `19/19` тестов **`PASS`** (`load_test_gap09_n02.test.js`, `071_r09_1_1_outbox_gate.test.js`, `071_r09_2_gap01_distribution.test.js`).

---

## 4. Оставшиеся неизвестные определения и готовность к откату / нагрузке `2x`

- **Оставшиеся неизвестные определения:** тела `104` функций и `40` триггеров production (включая `buyer_internal.*`, `tozon_internal.*`, `buyer_portal_*`, `guard_vg_*`, `construction_cash_guard()`, `fn_log_unit_status_change()`, `update_deal_atomic`, `terminate_deal_atomic`, `amend_deal_atomic`) отсутствуют в каталожном снимке.
- **Готовность отката и нагрузки `2x`:**
  - Применимость `060–082` на точной структуре таблиц/ограничений production PostgreSQL 17.6 подтверждена.
  - Для повторного отката (`R09.4C.1`) и `2x` нагрузки (`N-02`/`A52`) в следующем шаге требуется синхронизировать `init-r09-4a-staging.mjs` и сидинг `load-test-gap09-n02.mjs` с реальными ограничениями production (`crm_roles`, `floors`/`sections`, `NOT NULL` на `projects`/`buildings`/`units`, удаление фейковых колонок `units.building_id`/`floor`/`area_sqm` и `leads.lost_reason_code`).
  - Статус `production_schema_parity` по структурам таблиц/ограничений/индексов/RLS/прав подтверждён на уровне каталога; по телам триггерных/существующих функций остаётся **`PARTIAL`** до получения `pg_get_functiondef`.
