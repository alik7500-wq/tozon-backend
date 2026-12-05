# R09.4E.3 — Проверка миграций `060–082` с существующими production-функциями и триггерами (`PostgreSQL 17.6`)

**Дата:** 2026-12-05  
**Версии кода:**
- Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): база `f9d86c9ec02df7c40212740e0d7714f88bab463b`

---

## 1. Происхождение, состав и согласованность входных снимков

1. **Прежний каталог (`TOZON_R09_4E_Production_Catalog_2026-12-04.json`):**
   - `project_id = yeslzrrcwgcqfxhgbrqk`, `postgres_version = 17.6`, `captured_at = 2026-12-03 19:18:34.921534+00`.
   - `112` базовых таблиц `public` (+ `views`/последовательности), `104` функции в `public`, `40` триггеров.
2. **Новый снимок функций и триггеров (`TOZON_R09_4E_Production_Functions_Triggers_2026-12-05.json`):**
   - `project_id = yeslzrrcwgcqfxhgbrqk`, `source = Supabase SQL connector; SELECT-only pg_get_functiondef and pg_get_triggerdef`.
   - Получен отдельно: функции зафиксированы в `2026-12-05 16:25:41.550866+00`, триггеры в `2026-12-05 16:25:56.888372+00`.
   - Содержит `121` функцию (`public`: `104`, `buyer_internal`: `9`, `tozon_internal`: `8`) и `40` триггеров.
   - **Согласованность между снимками:** `104/104` функций `public` и `40/40` триггеров полностью совпадают между первым и вторым снимком (`inCatOnly = []`, `inNewOnly = []`).
   - **Граница снимка:** это дополнение к каталогу (`pg_get_functiondef` + `pg_get_triggerdef`), а **не полный `pg_dump`**; бизнес-строки отсутствуют.

---

## 2. Восстановление на изолированной PostgreSQL 17.6 и зависимости

В изолированном контейнере `postgres:17.6-alpine` (`PostgreSQL 17.6`, БД `prod_replica_fn`) восстановлены:
- схемы `public`, `buyer_internal`, `tozon_internal`, расширение `pgcrypto`, роли `anon`, `authenticated`, `service_role` (`BYPASSRLS`);
- **`112` базовых таблиц `public`** из каталога с точными типами, `NOT NULL`, `DEFAULT`, `PK`/`UNIQUE`/`CHECK`/`FK`, индексами, RLS, политиками и правами;
- **`121/121` функций** (`functionsFailed = []`) с сохранением исходных владельцев (`postgres`), `SECURITY DEFINER`, `search_path` (`proconfig`) и `ACL`;
- **`40/40` триггеров** (`triggersFailed = []`) с сохранением состояния включения (`enabled = O`).
- **Обнаруженная зависимость вне `public`:** `tozon_internal.assign_customer_pko_number()` обновляет таблицу-счётчик `tozon_internal.customer_pko_counter (id, last_number)` (отсутствует в `public`-каталоге, локально создана минимальная таблица `(id integer PRIMARY KEY, last_number bigint NOT NULL DEFAULT 0)` со строкой `id = 1` для работы триггера `zz_customer_pko_number`).
- Заглушки для guard-функций (`guard_vg_deal_reassignment`, `guard_vg_cash_document`, `construction_cash_guard`) **не использовались** — выполнены их реальные определения. Внешние сервисы отключены.

---

## 3. Результаты миграций `060–082` и совместных сценариев

- **Миграции `060–082`:** применены все **`23/23` миграции (`OK`)** без конфликтов с существующими 121 функцией и 40 триггерами.
- **Сценарий 1 (Лид и привязка контакта):** `leads` (`leadId = 1`) + `fn_resolve_or_create_active_contact_result` (`contactId = 1`, `contacts`), `ok = true`.
- **Сценарий 2 (Назначение и смена этапа):** `fn_assign_lead_atomic` (`success = true`) + `fn_update_lead_stage_atomic` (`NEW → IN_PROGRESS`, `success = true`).
- **Сценарий 3 (Создание задачи):** `tasks` (`taskId = 1`, `ok = true`).
- **Сценарий 4 (Договор и финансовые записи с реальными production-триггерами):**
  - `deals` (`dealId = 1`, `contract_number = D-4E3-1`, отработали `crm_deal_number`, `buyer_portal_*`, `queue_deal_sms`);
  - `deal_payment_schedules` (`scheduleId = 1`, статус `UPCOMING`, отработали `buyer_portal_schedule_notice`, `queue_schedule_sms`);
  - `payments` (`paymentId = 1`, отработали `crm_payment_number`, `guard_vg_cash_document`, `construction_payment_guard`, `zz_customer_pko_number`, `buyer_portal_payment_notice`, `queue_payment_sms`).
- **Сценарий 5 (`outbox` без дублей):**
  - триггеры `068` автоматически поставили `3` события в `crm_event_outbox` (`outboxDupKeys = 0`);
  - `fn_claim_outbox_batch` захватил `3` события, `fn_apply_outbox_effect` + `fn_complete_outbox_event` применили `3` эффекта (`taskDupEffects = 0`).

---

## 4. Аудит привилегий до и после `060–082`

- **Существующие открытые права (pre-060, не менялись):**
  - `224` записи `GRANT` на таблицы для `PUBLIC`/`anon`/`authenticated` (pre-existing в production);
  - `14` записей `EXECUTE` на `SECURITY DEFINER` функции для `PUBLIC`/`anon`/`authenticated` (`create_atomic_expense`, `create_atomic_payment`, `create_income_payment_atomic`, `fn_log_unit_status_change`, `update_deal_atomic`, `void_income_payment_atomic`).
- **Новые права после `060–082`:**
  - Новые открытые права на таблицы (`PUBLIC`/`anon`/`authenticated`): **`[]` (0)**.
  - Новые `SECURITY DEFINER` функции с `PUBLIC EXECUTE`: **`3` триггерные функции `068`** (`fn_trg_leads_enqueue_outbox`, `fn_trg_lead_assignment_enqueue_outbox`, `fn_trg_lead_comm_enqueue_outbox`); напрямую через PostgREST `/rpc/` триггерные функции не вызываются, все пользовательские RPC (`060–082`) закрыты от `PUBLIC`/`anon`/`authenticated`.

---

## 5. Неизвестные объекты и готовность к повторному откату / нагрузке

- **Неизвестные объекты:** полное содержимое схем `buyer_internal` и `tozon_internal` (таблицы/последовательности вне `public`, кроме выявленной `tozon_internal.customer_pko_counter`) в `public`-каталоге не представлено.
- **Совместимость в проверенных сценариях:** применимость миграций `060–082` (`23/23 OK`) и отсутствие конфликтов подтверждены **только для перечисленных в разделе 3 сценариев** (создание лида + привязка контакта, назначение + смена этапа, создание задачи, вставка `deals` + `deal_payment_schedules` + `payments`, outbox без дублей). Полная совместимость всех `121` функций и `40` триггеров (включая `update_deal_atomic`, `terminate_deal_atomic`, `amend_deal_atomic`, ветки `buyer_portal_*`, строительные/складские триггеры и цикл отката) в `R09.4E.3` не проверялась.
  - Следующий шаг — синхронизация тестового инициализатора [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs) и сидинга [load-test-gap09-n02.mjs](file:///d:/tozon-crm/server/src/scripts/load-test-gap09-n02.mjs) с подтверждённой структурой production для повторного отката (`R09.4C`) и финальной `2x`-нагрузки (`N-02`/`A52`).
