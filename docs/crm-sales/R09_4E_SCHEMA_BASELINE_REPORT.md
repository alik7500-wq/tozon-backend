# R09.4E — Сверка production-схемы и фиксация исходных объёмов (`N-02` / `A51` / `A52`)

**Дата:** 2026-12-03  
**Версии кода:**
- Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`): база `8e90fb6cd307a6ba65dc73472c2fc617b51fa931`
- Frontend (`alik7500-wq/tozon-crm`, `a00`): `34870040106d21a26a7b5c03bb62190c31fe0381`

---

## 1. Доступ к production-метаданным (только чтение)

- **Проверенный доступ в рабочей среде:**
  - `server/.env` содержит только `SUPABASE_URL=https://yeslzrrcwgcqfxhgbrqk.supabase.co` и `SUPABASE_KEY` с JWT-ролью `anon` (`length=208`, без `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_SERVICE_ROLE_KEY`).
  - `supabase` CLI в системе не установлен (`command not found`).
  - Запрос метаданных OpenAPI `GET /rest/v1/` с ключом из `server/.env` вернул **`HTTP 401`**.
- **Выгрузка данных:** персональные данные, записи звонков, токены, содержимое переписок и бизнес-записи не выгружались; изменения в production не вносились.
- **Конкретный недостающий доступ:** для завершения сверки необходимы:
  1. Read-only schema-only дамп production (`pg_dump --schema-only`, включая колонки, типы, defaults, ограничения, индексы, триггеры, функции, RLS-политики и `GRANT`/роли), выполненный владельцем проекта или read-only CI-раннером;
  2. Агрегированные `COUNT(*)` (без строк и PII) по таблицам `leads`, `contacts` (и/или `lead_contacts`), `tasks`, `lead_communications`, `lead_stage_history`, `lead_assignment_history`, `deals`, `crm_event_outbox`, `user_notifications`, `crm_automation_executions`, `projects`, `users`.

---

## 2. Сравнение с тестовым контуром (`init-r09-4a-staging.mjs` и миграции `060–082`)

Поскольку read-only доступ к production PostgreSQL отсутствует, статус соответствия:
- **`production_schema_parity`:** **`NOT_VERIFIED`**

### 2.1 Ожидаемые изменения миграций `060–082`
Миграции `060`–`082` добавляют в схему:
- таблицы: `crm_event_outbox`, `crm_outbox_settings`, `crm_automation_rules`, `crm_automation_executions`, `user_project_access`, `lead_stage_history`, `lead_contacts` / структуры слияния контактов (`075`–`078`), `call_records` / `call_ai_jobs` (`080`–`082`), поля `pool_next_attempt_at` / `pool_attempts` (`072`);
- RPC-функции: `fn_query_leads_unified`, `fn_assign_lead_atomic`, `fn_select_and_assign_lead_atomic`, `fn_transition_lead_stage_atomic`, `fn_claim_outbox_batch`, `fn_complete_outbox_event`, `fn_apply_outbox_effect`, `fn_set_user_project_access` и др.;
- триггеры outbox (`068`–`070`) и закрытие `PUBLIC`/`anon`/`authenticated` `GRANT`/`EXECUTE` с RLS.

### 2.2 Расхождения вручную созданной базовой схемы (`init-r09-4a-staging.mjs`)
1. **Добавленные в `R09.4D` недостающие pre-060 объекты:** `deals.cancelled_at`, `deals.cancellation_reason`, `tasks.completed_at`, `tasks.created_at`, `leads.lost_reason_code`, `dictionaries`, `crm_user_presence`, `crm_activity_events`.
   - *Влияние на миграции:* напрямую `060–082` не ломают, но без них падали реальные запросы приложения (`GET /api/leads/performance`, `GET /api/dictionaries`, `GET/POST /api/auth/activity/*`).
   - *Влияние на откат:* откат `060–082` их не удаляет (они принадлежат базовой схеме).
2. **Отсутствующая в staging таблица `sales_plans`:**
   - *Влияние на приложение:* `ManagerPerformanceService` получает `404` от PostgREST на `GET /rest/v1/sales_plans` и обрабатывает fallback без `500`, но функциональность планов продаж на staging не проверяется на реальной таблице.
   - *Влияние на откат:* требуется сверка точной DDL-структуры `sales_plans` по production schema dump.
3. **`service_role` (`BYPASSRLS`) и дополнительные `GRANT` в `init-r09-4a-staging.mjs`:**
   - В тестовом инициализаторе заданы `ALTER ROLE service_role WITH BYPASSRLS`, `GRANT ALL ON public.dictionaries, public.crm_user_presence, public.crm_activity_events TO service_role` и `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role`.
   - *Влияние:* в управляемом Supabase `service_role` штатно обладает `BYPASSRLS`; при миграции и откате `060–082` это обеспечивает работу серверного backend (например, вставку в `user_notifications` при включённом RLS), не ослабляя закрытие прав для `anon`/`authenticated`.

---

## 3. Baseline объёмов и профиль нагрузки `2x`

- Профиль сохранён в [r09_4e_baseline_profile.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4e_baseline_profile.json):
  - `baselineStatus = ACCESS_MISSING`, `capturedAt = null`, `source = null`, `productionBaselineCounts = null` по всем таблицам.
  - Задан шаблон `synthetic2xProfileTemplate` для масштабирования `2x` не только по `leads`, но по всем значимым таблицам (`leads`, `contacts`, `tasks`, `lead_communications`, `lead_stage_history`, `lead_assignment_history`, `deals`, `crm_event_outbox`, `user_notifications`, `crm_automation_executions`, `projects`, `users`) с сохранением распределения по проектам, 9 каноническим стадиям (`NEW`..`LOST`), менеджерам (`user_project_access`, `lead_distribution_settings.max_open_leads_per_rep`) и внешним ключам.
- Нагрузочный тест на этапе `R09.4E` не запускался.

---

## 4. Исправления границ браузерного вердикта

Обновлён [verify-r09-4d-browser-load.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4d-browser-load.mjs) (`node --check` пройден):
1. **Ошибки фоновых сессий:** условие `bgErrors === 0` включено в критерий `status === 'PASS'`.
2. **Разделение открытия карточки и загрузки истории:** проверка открытия `LeadDrawer` переименована в `cardOpenVerified` и больше не выдаётся за проверку истории.
3. **Отдельный замер первой страницы истории:** перед открытием карточки в тестовую БД (`TEST_DATABASE_URL`) добавляется запись в `lead_stage_history` с уникальным маркером, после открытия карточки выполняется клик по вкладке `История`, замеряется `historyFirstPageMs` до появления заголовка `История назначения и движения лида` и реального содержимого маркера в DOM (`historyLoad.verified`, `historyLoad.withinReadSla`).
4. **Явная тестовая БД:** скрипт требует `process.env.TEST_DATABASE_URL` и никогда не использует `DATABASE_URL` для тестовых записей.

---

## 5. Готовность миграций, отката и повторной нагрузки

- **Миграции (`038..082`) и совместимый откат (`R09.4C.1`):** работают на локальном PostgreSQL 16.4 / PostgREST v12.2.3 / nginx, но до сверки с production schema dump статус `A51` остаётся **`PARTIAL`**.
- **Повторная нагрузка (`N-02` / `A52`):** инструментарий и обновлённый браузерный скрипт готовы; финальный `2x` прогон следует выполнить после получения агрегированных production-объёмов и schema-only дампа.
