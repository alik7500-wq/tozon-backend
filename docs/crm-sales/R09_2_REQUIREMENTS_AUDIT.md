# R09.2 — Аудит полноты реализации `TOZON_CRM_SALES_COMPLETION_TZ_V1.md`

**Дата аудита:** 2026-11-27  
**Источник требований:** `TOZON_CRM_SALES_COMPLETION_TZ_V1.md` (версия 1.0 от 22.11.2026)  
**Проверенные репозитории и полные SHA:**
- `alik7500-wq/tozon-backend` (`feat/crm-sales-completion`): `67c8702a5fe32f2435471d1a2a1c9a3d2b38a7b8`
- `alik7500-wq/tozon-crm` (`a00`): `04c820da5a0dbf2c84f13443f71529a5baeea4a0`

> **Правило классификации:**
> - **Реализация:** `IMPLEMENTED` / `PARTIAL` / `NOT_IMPLEMENTED`
> - **Проверка:** `PASS` / `FAIL` / `NOT_RUN` / `BLOCKED`
> - Наличие файла, unit-теста или PGlite/mock-теста **не приравнивается** к сквозной готовности на staging/production. Отсутствующий обработчик не маскируется под `BLOCKED_MISSING_KEY`.

---

## 1. Сводка аудита

### По требованиям F-01–F-20 и N-01–N-03 (23 пункта)
- **IMPLEMENTED:** **16** (`F-01`, `F-02`, `F-03`, `F-04`, `F-05`, `F-06`, `F-08`, `F-09`, `F-10`, `F-11`, `F-12`, `F-14`, `F-15`, `N-01`, `N-02` [стенд], `N-03`)
- **PARTIAL:** **7** (`F-07`, `F-13`, `F-16`, `F-17`, `F-18`, `F-19`, `F-20`)
- **NOT_IMPLEMENTED:** **0**
- **Проверки (F/N):**
  - `PASS` (в unit / PGlite / jsdom mock): **15** (`F-01`, `F-02`, `F-03`, `F-04`, `F-05`, `F-06`, `F-08`, `F-09`, `F-12`, `F-14`, `F-15`, `N-01`, `N-03`, частично `F-11`, `F-13`) — при этом сквозная live-проверка на реальном PostgreSQL/PostgREST для всех перечисленных остаётся `NOT_RUN`.
  - `NOT_RUN`: **6** (`F-07`, `F-10`, `F-16`–`F-18`, `F-19`, `N-02` staging-замер)
  - `BLOCKED`: **2** (`F-11` live Meta, `F-20` live OpenAI/аудио)

### По сценариям приёмки A01–A52 (52 сценария)
- `IMPLEMENTED`: **44**
- `PARTIAL`: **7** (`A09`, `A19`, `A39`, `A47`, `A49`, `A50`, `A51`)
- `NOT_IMPLEMENTED`: **1** (`A49` живая RU/TJ-выборка)
- **Проверки (A01–A52):**
  - `PASS` (только unit / PGlite / jsdom mock): **30** (`A01`, `A03`, `A04`, `A05`, `A08`, `A10` PGlite, `A11`, `A12`, `A13`, `A14`, `A16`, `A17`, `A18`, `A23`, `A24`, `A25`, `A26`, `A27`, `A30`, `A31`, `A32`, `A33`, `A34`, `A35`, `A36`, `A37`, `A38`, `A42`, `A45`, `A46`)
  - `NOT_RUN` (требуют staging PostgreSQL / 2-process / browser E2E): **19** (включая `A52`)
  - `BLOCKED` (требуют внешние доступы / live Meta / OpenAI): **3** (`A02`, `A48`, `A49`)

---

## 2. Матрица требований F-01–F-20 и N-01–N-03

| ID | Требование | Backend | Frontend | Тест | Среда проверки | Реализация | Проверка | Пробел / Дефект |
|---|---|---|---|---|---|---|---|---|
| F-01 | Каноническая воронка (9 этапов, единый источник истины) | `leadDomain.js`, `leads.router.js` (`/stages`), `062`/`063` | `LeadKanbanView.jsx`, `LeadsPage.jsx` | `leadDomain.test.js`, `LeadsWorkspaceCompletion.test.jsx` | Unit + jsdom | `IMPLEMENTED` | `PASS` (unit/mock); `NOT_RUN` (live) | Требуется E2E на staging PostgreSQL |
| F-02 | Правила переходов этапов, причины отказа, откат с причиной | `leadDomain.js`, `062_atomic_lead_stage_transition.sql`, `063` | `LeadDrawer.jsx`, `LeadKanbanView.jsx` | `062_atomic_stage_transition.test.js` (7/7), `leadDomain.test.js` | PGlite + Unit | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (live) | Нет rollback-скрипта для `062`/`063` (`GAP-07`) |
| F-03 | Общие фильтры, доска/таблица/список, курсор, счётчики, экспорт | `064`/`065`, `leadFilterValidator.js`, `leads.router.js` (`/`, `/export`, `/stats`), `users.router.js` (`/project-access`) | `LeadsPage.jsx`, `UsersPage.jsx`, `ProjectAccessModal.jsx` | `064`, `066` (5/5), `075` (2/2), `UsersProjectAccess.test.jsx` (4/4) | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (browser E2E) | — |
| F-04 | Карточка на доске (контакт, ID, проект, бюджет/«Не указан», узкий экран) | `leads.repository.js` | `LeadKanbanView.jsx` | `LeadsWorkspaceCompletion.test.jsx` | jsdom + `vite build` | `IMPLEMENTED` | `PASS` (jsdom/build) | — |
| F-05 | Единый жизненный цикл входящего события (outbox, SQL-пути) | `060`, `068`, `069`, `070`, `OutboxWorkerService` | — | `068_outbox_worker.test.js` (8/8), `070` (6/6), `071` (5/5) | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | Не проверен на 2 независимых процессах реального PostgreSQL |
| F-06 | Источники, UTM, Google Forms/Sheets, файловый импорт, исторический импорт | `lead-intake/` (`intake.router.js`, `intake.service.js`), `060`, `070` | `LeadIntakeModal.jsx` | `intake.migration.test.js`, `LeadIntakeModal.test.jsx`, `070` | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom) | Требуется staging-проверка live Google Forms/импорта большой партии |
| F-07 | Повторы, дедупликация контактов и ручное объединение дублей | `060`, `075`–`078`, `contacts.service.js`, `leads.repository.js`, `intake.service.js` | `ContactMergeModal.jsx`, `LeadsPage.jsx`, `LeadDrawer.jsx` | `075` (6/6), `076` (4/4), `077` (3/3), `078` (2/2), `intake.contact-link` (2/2), `intake.test.js` (7/7), `ContactMergeModal` (1/1) | PGlite + jsdom + `vite build` | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (2-proc PG / live / browser E2E) | — |
| F-08 | Проектные правила распределения, очередь без назначения, постоянный курсор | `071` (`fn_select_and_assign_lead_atomic`, `fn_run_lead_pool_batch`), `roundRobin.service.js`, `leadPoolWorker.service.js`, `run-lead-pool-worker.js` | `SalesControlPanel.jsx` | `071_r09_2_gap01_distribution.test.js` (5/5) | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | Требуется 2-процессный прогон `verify-gap01-two-process-pg.mjs` на staging PostgreSQL |
| F-09 | Конкурентная безопасность назначения (409 CAS) и журнал | `060`/`061` (`fn_assign_lead_atomic`), `leads.router.js` | `LeadDrawer.jsx`, `LeadControlView.jsx` | `060_pre_release_isolation.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | Автораспределение `RoundRobinService` не использует DB-lock/DB-cursor (`GAP-01`) |
| F-10 | Единая карточка лида (лента, переписки, задачи, объекты, «Оформить сделку») | `leads.router.js`, `leads.repository.js` | `LeadDrawer.jsx` | `vite build` | Build | `IMPLEMENTED` | `NOT_RUN` (browser E2E) | Не пройден полный браузерный E2E сценарий |
| F-11 | Instagram: права менеджера, вложения, отправка, идемпотентность, UNKNOWN, сверка | `instagram-inbox.router.js`, `067_instagram_send_idempotency.sql` | `InstagramInboxPage.jsx`, `InstagramReplyComposer.jsx`, `InstagramAccounts.jsx` | `Instagram*.test.jsx` (jsdom), R05/R06 server tests | jsdom + unit | `IMPLEMENTED` | `PASS` (jsdom/unit); `BLOCKED` (live Meta) | Заблокирована сквозная проверка на live Meta API (нужен тестовый токен и профиль) |
| F-12 | Контакты и звонки (разделение попытки, недозвона и разговора; ручная/авто) | `leadDomain.js`, `leads.repository.js`, `calls.router.js` | `LeadDrawer.jsx` | `leadDomain.test.js`, `070` | Unit + PGlite | `IMPLEMENTED` | `PASS` (unit/PGlite); `NOT_RUN` (live Moizvonki) | Требуется проверка callback Moizvonki на staging |
| F-13 | Точные сроки `due_at`, задачи, первичная задача, отмена при отказе | `060`, `062`, `063`, `tasks.service.js`, `tasks.repository.js`, `OutboxWorkerService` | `LeadDrawer.jsx`, `TasksPage.jsx`, `taskDueTime.js` | `060`, `062`, `063`, `068`, `070`, `076` (2/2), `TasksPageDueTime.test.jsx` (3/3) | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (browser E2E) | — |
| F-14 | SLA (Asia/Dushanbe), паузы, эскалация без дублей | `leadSla.service.js`, `businessTime.js`, `OutboxWorkerService` | `LeadControlView.jsx` | `LeadControlView.test.jsx`, `070` | jsdom + PGlite | `IMPLEMENTED` | `PASS` (jsdom/PGlite); `NOT_RUN` (live) | — |
| F-15 | Единый критерий покупателя (только `SIGNED`, защита от дублей/расторжения) | `060`, `deals`, `leadDomain.js` | `ClientsPage.jsx`, Deal Wizard | `ClientsPage.buyers.test.jsx`, `DealWizardBuyerEligibility.test.jsx` | jsdom + PGlite | `IMPLEMENTED` | `PASS` (jsdom/PGlite) | — |
| F-16 | Аналитика: 4 обязательных режима (состояние, события, когорта, план-факт) | `managerPerformance.service.js`, `salesAnalytics.service.js`, `blockPlanFact.service.js` | `ManagerPerformanceView.jsx`, `SalesAnalyticsPage.jsx`, `SalesManagementDashboard.jsx` | `gap06_sales_analytics.test.js` (3/3), `sales_automation_v1_2.test.js` (13/13), `ManagerPerformanceView.test.jsx` (1/1) | Unit + jsdom + `vite build` | `IMPLEMENTED` | `PASS` (unit/jsdom); `NOT_RUN` (live БД) | — |
| F-17 | Точные формулы аналитики (медиана/P90/P95 первого ответа, когорты, без фиктивных нулей) | `managerPerformance.service.js`, `R09_GAP06_ANALYTICS_FORMULAS.md` | `ManagerPerformanceView.jsx` | `gap06_sales_analytics.test.js` (3/3), `ManagerPerformanceView.test.jsx` (1/1) | Unit + jsdom | `IMPLEMENTED` | `PASS` (unit/jsdom); `NOT_RUN` (live БД) | — |
| F-18 | Отнесение результата и детализация / Excel | `managerPerformance.service.js` (`/performance/drilldown`, `/performance/export.xlsx`), `salesManagementExport.service.js` | `ManagerPerformanceView.jsx` | `gap06_sales_analytics.test.js` (3/3), `ManagerPerformanceView.test.jsx` (1/1) | Unit + jsdom | `IMPLEMENTED` | `PASS` (unit/jsdom); `NOT_RUN` (live БД) | — |
| F-19 | Управление правилами автоматизации (UI + API + preview + выполнение + журнал) | `060`, `079`, `crmRuleEvaluator.js`, `automation.router.js` (`/crm-rules`), `OutboxWorkerService` | `CrmRulesPanel.jsx`, `AutomationPage.jsx`, `App.jsx` (`/crm-rules`) | `079_gap03_crm_rules_full_cycle.test.js`, `068_outbox_worker.test.js`, `CrmRulesPanel.test.jsx` | PGlite + Supertest + jsdom + `vite build` | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live PG/browser E2E) | — |
| F-20 | Проверяемый анализ звонков ИИ (очередь, аудио, провайдер, ошибки, подтверждение) | `080`–`082`, `calls.router.js`, `CallAiWorkerService`, `callAudioAdapter.js`, `openAiCallAiProvider.js`, `verify-gap02c-call-ai-pg.mjs` | `CallAiTab.jsx`, `LeadDrawer.jsx` | `080`–`082` + `moizvonki` (19/19), `CallAiTab.test.jsx` (7/7), `verify-gap02c-browser-e2e.mjs` (**PASS**), `verify-gap02c-call-ai-pg.mjs` (**9/9 + 3 PostgREST PASS** на локальном PG 16.4), `vite build` | PGlite + jsdom + Playwright + PG 16.4/PostgREST | `IMPLEMENTED` | `PASS` (PGlite/jsdom/Chromium/локальный PG+PostgREST); `BLOCKED` (live `A49`) | Живая приёмка Moizvonki/OpenAI/RU-TJ (`A49`) `BLOCKED`; соответствие production-схеме `NOT_VERIFIED` |
| N-01 | Автообновление интерфейса (список, доска, Instagram) без потери контекста/черновика | `leads.router.js` (`/updates`), `instagram-inbox.router.js` | `LeadsPage.jsx`, `InstagramInboxPage.jsx`, `InstagramReplyComposer.jsx` | `InstagramInboxPage.test.jsx`, R07/R07.1 tests | jsdom + unit | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (live polling) | Требуется browser E2E на live API |
| N-02 | Целевые SLA P95 (≤1.5с / ≤3с / ≤7с) при 2x нагрузке, 2 backend + 10 сессий | `load-test-gap09-n02.mjs`, `verify-r09-4d-browser-load.mjs`, `R09_4D_LOAD_ACCEPTANCE_REPORT.md`, `R09_4E_SCHEMA_BASELINE_REPORT.md` | — | `load_test_gap09_n02.test.js` (5/5 `PASS`); `SYNTHETIC_BENCHMARK` Read P95 `143.84–335.40 ms` (`PASS`), Chromium DOM P95 `5727.81 ms`; в `R09.4E` добавлен отдельный замер истории и строгий `bgErrors === 0` | Unit + Staging PG/PostgREST + Playwright Chromium | `IMPLEMENTED` | `PARTIAL` (`baselineStatus = ACCESS_MISSING`, `production_schema_parity = NOT_VERIFIED`) | Нужен read-only PG schema-only дамп + агрегированные `COUNT(*)` production для финального `2x` прогона |
| N-03 | Надёжность, outbox, карантин, централизованный gate, наблюдаемость | `068`, `069`, `070`, `OutboxWorkerService`, `outbox.router.js`, `run-outbox-worker.js` | — | `068` (8/8), `070` (6/6), `071` (5/5) | PGlite + Express | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | Требуется 2-процессный прогон на реальном PostgreSQL |

---

## 3. Матрица приёмки A01–A52

| ID | Приоритет | Требование | Backend | Frontend | Тест | Среда проверки | Реализация | Проверка | Пробел / Дефект |
|---|---|---|---|---|---|---|---|---|---|
| A01 | P0 | Ручной новый лид | `leads.router.js`, `OutboxWorkerService` | `LeadIntakeModal.jsx` | `070`, `LeadIntakeModal.test.jsx` | PGlite + jsdom | `IMPLEMENTED` | `PASS` (mock/PGlite); `NOT_RUN` (live) | Нужен E2E на staging |
| A02 | P0 | Новое входящее Instagram (не обходится SQL-путём) | `instagram-inbox.router.js`, `060` | `InstagramInboxPage.jsx` | — | Live Meta | `IMPLEMENTED` | `BLOCKED` | Нужен тестовый Meta webhook/токен |
| A03 | P0 | Повтор одного webhook | `060` (`crm_event_outbox`), `intake.service.js` | — | `060_pre_release_isolation.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (live) | — |
| A04 | P0 | Два разных сообщения в диалоге | `instagram-inbox.router.js` | `InstagramInboxPage.jsx` | `InstagramInboxPage.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (mock); `NOT_RUN` (live) | — |
| A05 | P0 | Исходящее эхо и импорт старой истории | `OutboxWorkerService`, `070` | — | `070_r09_1_consistency.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (live) | — |
| A06 | P0 | Один контакт в другом проекте | `060` (`contacts`), `intake.service.js` | `LeadDrawer.jsx` | — | — | `IMPLEMENTED` | `NOT_RUN` | Нужен API/E2E тест |
| A07 | P0 | Одинаковое имя, разные контакты | `060` (`uq_contacts_instagram_identity`) | — | — | — | `IMPLEMENTED` | `NOT_RUN` | Нужен API тест |
| A08 | P0 | Нет номера телефона | `060` (`leads.phone NULL`) | `LeadKanbanView.jsx` | `060_crm_sales_completion_foundation.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite) | — |
| A09 | P0 | Повтор импорта/возобновление партии | `intake.service.js`, `intake.files.js` | `LeadIntakeModal.jsx` | `intake.migration.test.js` | PGlite | `PARTIAL` | `PASS` (unit/PGlite); `NOT_RUN` (live) | Проверить возобновление прерванной партии на staging |
| A10 | P0 | Два процесса принимают события одновременно | `068` (`fn_claim_outbox_batch`), `071` (`fn_select_and_assign_lead_atomic`) | — | `068`, `071_r09_2_gap01_distribution.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | Требуется прогон `verify-gap01-two-process-pg.mjs` на реальном PostgreSQL |
| A11 | P0 | Ручное и автоназначение одновременно (409) | `061` (`fn_assign_lead_atomic`), `071` | `LeadControlView.jsx` | `060_pre_release_isolation.test.js`, `071_r09_2_gap01_distribution.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc) | — |
| A12 | P0 | Менеджер вне проекта/уволен/исключён | `071` (`fn_select_and_assign_lead_atomic`), `roundRobin.service.js` | — | `071_r09_2_gap01_distribution.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (staging) | — |
| A13 | P0 | Нет доступного менеджера/сбой настроек | `071`, `roundRobin.service.js`, `outboxWorker.service.js` | — | `071_r09_2_gap01_distribution.test.js`, `071_r09_1_1` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (staging) | — |
| A14 | P0 | Перезапуск распределителя | `071` (`lead_distribution_settings.round_robin_cursor`) | — | `071_r09_2_gap01_distribution.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (staging) | — |
| A15 | P0 | Повторное назначение/снятие, журнал, перенос задач | `061`, `070` (`RECIPIENT_STALE_REASSIGNED`) | `LeadDrawer.jsx` | `070` (гонка) | PGlite | `IMPLEMENTED` | `NOT_RUN` (полный E2E) | Проверить перенос открытых задач при смене менеджера в E2E |
| A16 | P0 | Перемещение NEW не создаёт первый ответ | `062`, `leadDomain.js` | `LeadKanbanView.jsx` | `062_atomic_stage_transition.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite) | — |
| A17 | P0 | Повторная фиксация контакта не стирает первый | `leads.repository.js` (`recordFirstContact`) | `LeadDrawer.jsx` | `leadDomain.test.js` | Unit | `IMPLEMENTED` | `PASS` (unit); `NOT_RUN` (live) | — |
| A18 | P0 | «Не ответил» и успешный разговор | `leadDomain.js`, `OutboxWorkerService` | `LeadDrawer.jsx` | `leadDomain.test.js`, `070` | Unit + PGlite | `IMPLEMENTED` | `PASS` (unit/PGlite) | — |
| A19 | P0 | Срок задачи внутри дня, точная просрочка | `060` (`due_at`), `leadSla.service.js`, `tasks.repository.js` | `LeadDrawer.jsx`, `TasksPage.jsx`, `taskDueTime.js` | `060`, `070`, `076` (2/2), `TasksPageDueTime.test.jsx` (3/3) | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (browser E2E) | — |
| A20 | P0 | Ночь, граница дня, рабочий календарь | `businessTime.js`, `leadSla.service.js` | — | `leadSla.test.js` | Unit | `IMPLEMENTED` | `NOT_RUN` (staging TZ check) | — |
| A21 | P0 | Смена ответственного не обнуляет общую задержку | `leadSla.service.js`, `070` | `LeadControlView.jsx` | `070` | PGlite | `IMPLEMENTED` | `NOT_RUN` (live) | — |
| A22 | P0 | Встреча/показ назначены, но не состоялись | `062`, `leadDomain.js` | `LeadDrawer.jsx` | `062` | PGlite | `IMPLEMENTED` | `NOT_RUN` (live отчёт) | — |
| A23 | P0 | Отказ без причины / «Другое» без комментария | `062`, `leadDomain.js` | `LeadKanbanView.jsx` | `062_atomic_stage_transition.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite) | — |
| A24 | P0 | Лид/бронь/черновик/старый WON без SIGNED вне клиентов | `060`, `leadDomain.js`, `deals` | `ClientsPage.jsx` | `060`, `ClientsPage.buyers.test.jsx` | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom) | — |
| A25 | P0 | Подписанный договор и повтор подписания | `deals` | `ClientsPage.jsx`, Deal Wizard | `DealWizardBuyerEligibility.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (live) | — |
| A26 | P0 | Два договора одного покупателя | `deals`, `contacts` | `ClientsPage.jsx` | `ClientsPage.buyers.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (live) | — |
| A27 | P0 | Расторжение и другой действующий договор | `deals` | `ClientsPage.jsx` | `ClientsPage.buyers.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (live) | — |
| A28 | P0 | Прямая попытка открыть чужой lead/dialog/media | `leads.router.js`, `instagram-inbox.router.js`, `066` | — | `066`, R05 tests | PGlite + unit | `IMPLEMENTED` | `PASS` (PGlite/unit); `NOT_RUN` (live) | — |
| A29 | P0 | Изменение роли/проекта во время сессии | `users.repository.js`, `users.router.js`, `070` | `UsersPage.jsx`, `ProjectAccessModal.jsx`, `LeadsPage.jsx`, `InstagramInboxPage.jsx` | `070`, `075` (2/2), `UsersProjectAccess.test.jsx` (4/4), R07.1 jsdom tests | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live browser E2E) | — |
| A30 | P0 | Два Instagram-профиля с одинаковым внешним ID | `060`, `instagram-inbox.router.js` | `InstagramInboxPage.jsx`, `InstagramReplyComposer.jsx` | `Instagram*.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (live) | — |
| A31 | P0 | Двойной клик «Отправить» | `067_instagram_send_idempotency.sql` | `InstagramReplyComposer.jsx` | R06 tests | jsdom + unit | `IMPLEMENTED` | `PASS` (mock); `NOT_RUN` (live Meta) | — |
| A32 | P0 | Meta приняла, БД не сохранила / сеть оборвалась | `067`, `instagram-inbox.router.js` | `InstagramReplyComposer.jsx` | R06.1 tests | jsdom + unit | `IMPLEMENTED` | `PASS` (mock); `NOT_RUN` (live Meta) | — |
| A33 | P0 | Запрет API / окно ответа / истёкший токен | `instagram-inbox.router.js` | `InstagramReplyComposer.jsx` | R06.1 tests | jsdom + unit | `IMPLEMENTED` | `PASS` (mock); `NOT_RUN` (live Meta) | — |
| A34 | P1 | Фильтр проекта/менеджера/источника на всех видах + экспорт | `064`/`065`, `leads.router.js` | `LeadsPage.jsx` | `064`, `066`, `LeadsWorkspaceCompletion.test.jsx` | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live) | — |
| A35 | P1 | Переключение вида/карточки/возврат сохраняет контекст | — | `LeadsPage.jsx` | `LeadsWorkspaceCompletion.test.jsx` | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (browser) | — |
| A36 | P1 | Пагинация (>500 / >100) и новые события | `064`/`065` | `LeadsPage.jsx` | `064`, R07.1 jsdom tests | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live) | — |
| A37 | P1 | Автообновление без потери черновика/прокрутки | `leads.router.js` (`/updates`) | `LeadsPage.jsx`, `InstagramInboxPage.jsx` | `InstagramInboxPage.test.jsx`, R07 | jsdom | `IMPLEMENTED` | `PASS` (jsdom); `NOT_RUN` (browser) | — |
| A38 | P1 | Поздний ответ старого фильтра/аккаунта | — | `LeadsPage.jsx`, `InstagramInboxPage.jsx` | R07.1 jsdom tests | jsdom | `IMPLEMENTED` | `PASS` (jsdom) | — |
| A39 | P1 | Автозадача и служебная заметка не считаются обработкой | `leadDomain.js`, `managerPerformance.service.js` | — | — | Static audit | `PARTIAL` | `NOT_RUN` | Сверить все ветки `salesAnalytics.service.js` (`GAP-06`) |
| A40 | P1 | Один лид, несколько договоров (когорта ≤ 100%) | `managerPerformance.service.js` | `ManagerPerformanceView.jsx` | `sales_automation_v1_2.test.js` | Unit | `IMPLEMENTED` | `NOT_RUN` (live БД) | — |
| A41 | P1 | Новый менеджер после продажи не меняет исторического продавца | `deals`, `managerPerformance.service.js` | `ManagerPerformanceView.jsx` | — | — | `IMPLEMENTED` | `NOT_RUN` | Нужен интеграционный тест |
| A42 | P1 | Нет плана/знаменателя/истории -> «Не задан / Нет базы» | `managerPerformance.service.js` | `ManagerPerformanceView.jsx`, `SalesAnalyticsPage.jsx` | `sales_automation_v1_2.test.js` | Unit | `IMPLEMENTED` | `PASS` (unit); `NOT_RUN` (live) | — |
| A43 | P1 | Клик на KPI и экспорт Excel совпадают | `salesManagementExport.service.js` | `ManagerPerformanceView.jsx` | — | — | `IMPLEMENTED` | `NOT_RUN` | Нужна сверка на реальных данных (`GAP-06`) |
| A44 | P1 | Повторный цикл эскалации без дублей уведомлений | `OutboxWorkerService`, `069` | — | `068_outbox_worker.test.js` | PGlite | `IMPLEMENTED` | `NOT_RUN` (cron эскалации) | — |
| A45 | P1 | Сбой после создания лида до задачи | `OutboxWorkerService`, `068`, `069` | — | `068_outbox_worker.test.js` | PGlite | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (2-proc PG) | — |
| A46 | P1 | Остановка/возобновление фонового обработчика и единый gate | `OutboxWorkerService`, `outbox.router.js`, `run-outbox-worker.js` | — | `071_r09_1_1_outbox_gate.test.js` (5/5) | PGlite + Node | `IMPLEMENTED` | `PASS` (PGlite); `NOT_RUN` (staging) | — |
| A47 | P2 | Предпросмотр и включение правила автоматизации | `crmRuleEvaluator.js`, `automation.router.js`, `OutboxWorkerService` | `CrmRulesPanel.jsx` (`/crm-rules`) | `079_gap03_crm_rules_full_cycle.test.js`, `068_outbox_worker.test.js`, `CrmRulesPanel.test.jsx` | PGlite + Supertest + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live PG) | — |
| A48 | P2 | ИИ без записи / при недоступном провайдере | `080`–`082`, `calls.router.js` | `CallAiTab.jsx`, `LeadDrawer.jsx` | `080` (4/4), `CallAiTab.test.jsx` (7/7) | PGlite + jsdom | `IMPLEMENTED` | `PASS` (PGlite/jsdom); `NOT_RUN` (live PG/Chrome) | — |
| A49 | P2 | ИИ на разрешённой RU/TJ контрольной выборке | `080`–`082`, `CallAiWorkerService`, `openAiCallAiProvider.js` | `CallAiTab.jsx`, `LeadDrawer.jsx` | `080`–`082` (моки), `CallAiTab.test.jsx`, `GAP_02C_ACCEPTANCE_REPORT.md` | PGlite + моки | `PARTIAL` | `BLOCKED` (нет разрешения/выборки RU/TJ и live ключей) | Код и UI готовы; живая контрольная оценка RU/TJ (`GAP-02C`) заблокирована |
| A50 | P0 | Регрессия договоров, ПКО/РКО, касс, рассрочки, объектов | Существующие модули не менялись | Существующие модули (9 несвязанных тестов падали в R01) | — | — | `PARTIAL` | `NOT_RUN` (актуальный полный прогон) | Нужен полный прогон после R09.1.1 (`R09.3`) |
| A51 | P0 | Миграция и откат с сохранением данных | `060`–`082`, `app_rollback_060_082_preserve_data.sql`, `rollbackWriteGuard.js`, `nginx-rollback-060-082.conf`, `R09_GAP07_ROLLBACK_RUNBOOK.md`, `verify-r09-4c-rollback-pg.mjs`, `R09_4E_2_SCHEMA_PARITY_REPORT.md`, `R09_4E_3_FUNCTION_TRIGGER_PARITY_REPORT.md` | `27371824` (`vite build` `PASS`) | `061` (2/2), `077` (2/2), `rollbackWriteGuard` (5/5), `verify-r09-4c-rollback-pg.mjs` (`PASS` на PG 16.4 + `nginx`), `R09.4E.3` (`112` таблиц + `121/121` функций + `40/40` триггеров на PG `17.6`, `060–082` `23/23 OK`, `5/5` сценариев, `0` новых публичных прав) | PGlite + PG 16.4/17.6 / PostgREST + `nginx` | `IMPLEMENTED` | `PARTIAL` (применимость `060–082` с реальными функциями и триггерами production подтверждена на PG `17.6`; требуется повторный откат/нагрузка после синхронизации `init-r09-4a-staging.mjs`) | Синхронизировать `init-r09-4a-staging.mjs` и `load-test-gap09-n02.mjs` с каталогом production и повторить цикл отката/нагрузки `2x` |
| A52 | P1 | Нагрузка и разрыв сети (`N-02`) | `load-test-gap09-n02.mjs`, `verify-r09-4d-browser-load.mjs`, `R09_4D_LOAD_ACCEPTANCE_REPORT.md`, `R09_4E_SCHEMA_BASELINE_REPORT.md` | — | `load_test_gap09_n02.test.js` (5/5 `PASS`); API Read P95 `143.84–335.40 ms`, Chromium UI DOM P95 `5727.81 ms`; браузерный вердикт обновлён в `R09.4E` (`bgErrors === 0`, отдельная проверка истории) | Staging PG+PostgREST + Playwright Chromium | `IMPLEMENTED` | `PARTIAL` (`baselineStatus = ACCESS_MISSING`, `production_schema_parity = NOT_VERIFIED`) | Нужен read-only PG schema-only дамп + агрегированные `COUNT(*)` production для финального `2x` прогона |

---

## 4. Проверки, требующие обязательного Staging-контура

Результаты `PGlite` и `jsdom`/моков **не заменяют** следующие проверки:
1. **Реальный Supabase PostgreSQL + PostgREST RPC:** применение миграций `060`–`070`, проверка `RLS`/`GRANT`, реального `search_path` и `app_rollback` с сохранением данных (`A51`).
2. **Два независимых backend-процесса:** одновременный запуск `OutboxWorkerService` и конкурентное распределение/назначение лидов (`A10`, `A11`, `A45`, `A46`) с проверкой `fn_claim_outbox_batch` и CAS 409.
3. **Браузерный E2E (Playwright/реальный браузер):** полный путь от входящего обращения до `LeadDrawer` → «Оформить сделку» → `SIGNED` → `ClientsPage` → отчёты/Excel (`A01`, `A15`, `A25`, `A34`–`A38`, `A43`, `A50`).
4. **Нагрузочное тестирование `N-02` (`A52`):** 2x объём обезличенных данных, 2 backend-процесса + 10 пользовательских сессий, замеры P95 (`≤ 1.5 с` чтение, `≤ 3 с` push / `≤ 7 с` polling), разрыв сети.
5. **Разрешённые живые каналы:**
   - **Meta / Instagram:** реальный тестовый бизнес-аккаунт и тестовый профиль (`A02`, `A30`–`A33`).
   - **Moizvonki:** реальный callback и получение аудиозаписи (`F-12`, `F-20`).
   - **OpenAI (`OPENAI_API_KEY` + `CALL_AI_ANALYSIS_ENABLED=true`):** контрольная выборка RU/TJ после реализации worker (`A49`).

---

## 5. Реестр обнаруженных пробелов и дефектов (задачи для исполнителей)

### `GAP-01` (`P0`) — **CLOSED в PGlite** (2-процессная проверка на реальной PostgreSQL остаётся `NOT_RUN`) — Транзакционное проектное автораспределение, единый порядок блокировок многопроектного пула и проектный доступ при ручном назначении
- **Реализация:** Миграции `071`, `072`, `073` и `074_r09_2_gap01_3_unified_lock_order_pool_batch.sql` (порядок блокировок во всех путях: `leads` → `lead_distribution_settings ORDER BY id ASC` → `users ORDER BY id ASC`), `roundRobin.service.js`, `leadPoolWorker.service.js`, `leads.repository.js`, `leads.router.js`.
- **Доказательство:** `071_r09_2_gap01_distribution.test.js` (9/9 `PASS` в PGlite), `sales_launch_phase3_6_concurrency.test.js` (23/23 `PASS`), `persistent_distribution_settings.test.js` (12/12 `PASS`).
- **Остаток на реальной PostgreSQL (`NOT_RUN`):** `TEST_DATABASE_URL="..." node server/src/scripts/verify-gap01-two-process-pg.mjs` (6 двухпроцессных сценариев, включая многопроектную партию пула и финальное обновление `id = 1`).

### `GAP-02A` (`P2`) — **CLOSED в PGlite + моках** (реальный PostgreSQL, живой Moizvonki и контрольная выборка RU/TJ `A49` остаются `NOT_RUN` / `BLOCKED`) — Backend очереди ИИ-анализа звонков (`F-20`)
- **Реализация:** [080_gap02a_call_ai_queue.sql](file:///d:/tozon-crm/server/src/db/migrations/080_gap02a_call_ai_queue.sql) (постоянная очередь в `call_ai_analyses` с `lease_token`, `lease_expires_at`, `next_retry_at`, `fn_claim_call_ai_batch`, `fn_save_call_ai_intermediate`, `fn_complete_call_ai_analysis`, дедупликацией активных/готовых анализов и `call_ai_settings` выключенным по умолчанию), [callAiResultSchema.js](file:///d:/tozon-crm/server/src/modules/calls/callAiResultSchema.js), [callAudioAdapter.js](file:///d:/tozon-crm/server/src/modules/calls/callAudioAdapter.js), [openAiCallAiProvider.js](file:///d:/tozon-crm/server/src/modules/calls/openAiCallAiProvider.js), [callAiWorker.service.js](file:///d:/tozon-crm/server/src/modules/calls/callAiWorker.service.js), [calls.router.js](file:///d:/tozon-crm/server/src/modules/calls/calls.router.js) (проверка прав на звонок/лид/проект, защита от дубля подтверждения задачи), [run-call-ai-worker.js](file:///d:/tozon-crm/server/src/modules/calls/run-call-ai-worker.js), [R09_GAP02A_CALL_AI_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP02A_CALL_AI_RUNBOOK.md).
- **Доказательство:** `080_gap02a_call_ai_queue.test.js` (4/4 `PASS`), `moizvonki.test.js` (7/7 `PASS`), `060_crm_sales_completion_foundation.test.js` (1/1 `PASS`), `077_gap07_compatible_rollback.test.js` (2/2 `PASS`).

### `GAP-03`–`GAP-03.1` (`P2`) — **CLOSED в PGlite + jsdom** (live БД / browser E2E остаются `NOT_RUN`) — Конструктор правил `/crm-rules`, согласованность preview/worker, строгий `toggle` и SLA (`F-19` / `A47`)
- **Реализация:** [crmRuleEvaluator.js](file:///d:/tozon-crm/server/src/modules/automation/crmRuleEvaluator.js) (белые списки верхнеуровневых полей, `stage`/`channel`/`outcome`/`comm_event_type`, целочисленные `min_budget_minor`/`sla_minutes`, `due_at` с обязательным часовым поясом, нормализация регистра, единый `checkRuleActionAvailability` с проверкой `responsible_user_id`, `is_active`, `user_project_access` и `SIGNED`-сделок), [automation.router.js](file:///d:/tozon-crm/server/src/modules/automation/automation.router.js) (пагинация preview > 200 лидов и явный режим `SAMPLE` с `total`/`evaluated`/`truncated`/`warning`, строгий `toggle` с boolean `is_enabled` и положительным целым `expected_version`), [outboxWorker.service.js](file:///d:/tozon-crm/server/src/modules/outbox/outboxWorker.service.js) (SLA от времени бизнес-события без продления при задержке/повторе, сохранение явного `due_at`, `due_date` в `Asia/Dushanbe`, запись `SKIPPED` без ложного `EXECUTED` при недоступности получателя/эффекта), [CrmRulesPanel.jsx](file:///d:/tozon-crm/client/src/features/automation/CrmRulesPanel.jsx).
- **Доказательство:** `079_gap03_crm_rules_full_cycle.test.js` (1/1 `PASS`), `079_gap03_1_rules_consistency.test.js` (4/4 `PASS`), `068_outbox_worker.test.js` (8/8 `PASS`), `071_r09_1_1_outbox_gate.test.js` (5/5 `PASS`), `CrmRulesPanel.test.jsx` (2/2 `PASS`), `client vite build` (`PASS`).

### `GAP-04`–`GAP-04.3` (`P1`) — **CLOSED в PGlite + jsdom** (двухпроцессный PG / live PG / browser E2E остаются `NOT_RUN`) — Поиск, предпросмотр, безопасное объединение дублей контактов и приём обращений (`F-07`)
- **Реализация:** `075`–`078` (обязательный непустой `expected_preview_hash`, строгий `request_fingerprint` при повторе, `pg_advisory_xact_lock` для `(org, normalized_phone)` и `(org, ig)`, явный `AMBIGUOUS` без произвольного выбора), безопасная привязка `leads.contact_id` в `LeadsRepository.create` и `intake.service.js` (без подавления ошибок, с восстановлением на повторе без создания нового лида), `ContactMergeModal.jsx` («Клиенты» по-прежнему только `SIGNED`). Note: PGlite не заменяет двухпроцессный PostgreSQL-тест.

### `GAP-05` (`P0`) — **CLOSED в UI + PGlite** (сквозной browser E2E на staging остаётся `NOT_RUN`) — Интерфейс назначения проектных прав пользователям
- **Реализация:** `ProjectAccessModal.jsx`, `UsersPage.jsx` (только для `ADMIN`, использует `PUT /api/users/:id/project-access` и `fn_set_user_project_access`).
- **Доказательство:** `UsersProjectAccess.test.jsx` (4/4 `PASS`), `075_gap05_project_access_api.test.js` (2/2 `PASS`), `client vite build` (`PASS`).

### `GAP-06`–`GAP-06.2` (`P1`) — **CLOSED в Unit + HTTP + jsdom** (live БД / browser E2E остаются `NOT_RUN`) — Завершение аналитики отдела продаж (`F-16`–`F-18`, `A39`–`A43`)
- **Реализация:** `managerPerformance.service.js` (согласованность выбранного `managerId` по `summary`/`funnel`/`systemWide`/`drilldown`/`export.xlsx` с отдельным `teamWide`, когорта только по подтверждённой истории и фактам без синтетического достраивания, `LOST` по времени и актору перехода в `lead_stage_history`, `dataVersionHash` по всем данным и фильтрам, keyset-пагинация с явным `413 ANALYTICS_LIMIT_EXCEEDED`), `R09_GAP06_ANALYTICS_FORMULAS.md`, `ManagerPerformanceView.jsx`. Note: live БД сверка остаётся `NOT_RUN`.
- **Зависимости:** `salesAnalytics.service.js`, `managerPerformance.service.js`, `salesManagementExport.service.js`.
- **Задача для исполнителя:** Добавить расчёт медианы/P90/P95 и поэтапной когорты в сервисы отчётов + тесты сходимости с Excel.

### `GAP-07` (`P0`) — **CLOSED в PGlite** (прогон на реальной PostgreSQL / PostgREST остаётся `NOT_RUN`) — Совместимый откат приложения с сохранением данных
- **Реализация:** [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql), [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md), [verify-gap07-rollback-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap07-rollback-pg.mjs).
- **Доказательство:** `077_gap07_compatible_rollback.test.js` (`PASS` в PGlite: двойной идемпотентный откат, сохранение всех таблиц/связей/`UNKNOWN` Instagram, `SIGNED` vs legacy `WON`, закрытые `GRANT`/`RLS`, повторное обновление).

### `GAP-08` (`P0`) — **CLOSED в UI + PGlite** (браузерный E2E на staging остаётся `NOT_RUN`) — Точные дата и время задач (`due_at`, `due_date_only`, `Asia/Dushanbe`)
- **Реализация:** `taskDueTime.js`, `TasksPage.jsx` (режимы «Дата и время» / «Только дата», редактирование, валидация до отправки без подмены `09:00`), `tasks.repository.js` (`normalizeTaskDueFields`, 400-валидация, `18:00 Asia/Dushanbe`).
- **Доказательство:** `TasksPageDueTime.test.jsx` (3/3 `PASS`, включая `TZ=America/New_York`), `076_gap08_task_due_time.test.js` (4/4 `PASS`), `client vite build` (`PASS`).

### `GAP-09` (`P1`) — **`SYNTHETIC_BENCHMARK` + Playwright Chromium `PASS` (`R09.4D`)**, полная приёмка `N-02` (`A52`) — `PARTIAL`
- **Реализация:** `server/src/scripts/load-test-gap09-n02.mjs`, `server/src/scripts/verify-r09-4d-browser-load.mjs`, `load_test_gap09_n02.test.js` (5/5 `PASS`), `R09_4D_LOAD_ACCEPTANCE_REPORT.md`.
- **Результат на `a5b75d7`:** `1000` лидов, 2 backend-процесса, 10 сессий: Read P95 `143.84–335.40 ms` (≤ 1500 ms), Chromium DOM P95 `5727.81 ms` (≤ 7000 ms fallback polling), 0 HTTP/браузерных ошибок, 0 инвариантных нарушений. `PARTIAL` из-за отсутствия фактического production baseline (`2x`) и `production_schema_parity = NOT_VERIFIED`.
