# R09.5 — Итоговая матрица приёмки и пакет выпуска TOZON CRM (Sales Completion)

- **Дата:** 2026-12-06
- **Backend (`alik7500-wq/tozon-backend`, `feat/crm-sales-completion`):** `04cd0f9c64329a3296f26e5739639c8aa74063cd`
- **Frontend (`alik7500-wq/tozon-crm`, `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Базы сравнения `origin/main`:** backend `261018ef557e54fbcfd0b31475fcb538c164201f`, frontend `27371824b27b68f9b2ff5420fe3e7ea303982132`
- **Production / внешние отправки / постоянные воркеры:** не изменялись и не включались.

---

## 1. Что готово и что блокирует выпуск

### Готово (подтверждено на `04cd0f9c` / `9268b9fa` и `34870040`)
1. **Единая согласованная схема и миграции `060–082`:** проверены на изолированном `PostgreSQL 17.6` с восстановленными `112` таблицами, `121` production-функцией, `40` production-триггерами (`guard_vg_cash_document` и др.) и `tozon_internal.customer_pko_counter` ([R09_4E_3_FUNCTION_TRIGGER_PARITY_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4E_3_FUNCTION_TRIGGER_PARITY_REPORT.md), [R09_4F_1_UNIFIED_STAGING_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_1_UNIFIED_STAGING_REPORT.md)).
2. **Безопасность RPC и таблиц PostgREST (`R09.4F.2`):** на реальных сигнатурах и валидных payload `service_role` → `200`, `anon` → `401` (`42501`), `authenticated` → `403` (`42501`), `has_function_privilege('public'|'anon'|'authenticated', ..., 'EXECUTE') = false`, `SET LOCAL ROLE anon/authenticated` → `42501` ([R09_4F_2_ROLLBACK_AND_RPC_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_2_ROLLBACK_AND_RPC_REPORT.md)).
3. **Совместимый откат и повторное обновление (`R09.4F.2`):** `app_rollback_060_082_preserve_data.sql` (2x идемпотентно), старый backend `261018ef` за реальным `nginx:1.27-alpine` (`nginx -t`, `200|DIRECT_BLOCKED`, `14` маршрутов записи → `503`, разрешённые `GET` → `200`), повторный накат `060–082` без потери данных и без дублей.
4. **Нагрузочная и браузерная приёмка `N-02` / `A52` (`R09.4F.3`):** профиль `≥ 2x` от подтверждённого baseline (`300` лидов / `250` задач / `216` сделок / `2408` уведомлений / `4` проекта / `20` пользователей / `6` `sales_plans`), `2` backend-процесса, `10` сессий, `60.4 s` measurement: read P95 ≤ `214.75 ms` (порог ≤ `1500 ms`), fallback polling в Chromium (`N = 20`) P95 = `5258.01 ms` (порог ≤ `7000 ms`), история в DOM `20/20` P95 = `812.74 ms`, `0` ошибок HTTP/таймаутов/браузера/инвариантов ([R09_4F_3_FINAL_LOAD_ACCEPTANCE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4F_3_FINAL_LOAD_ACCEPTANCE_REPORT.md)).
5. **Финальная целевая регрессия и сборка (`R09.5`):** backend `29/29` файлов (`122/122` тестов) `PASS`, frontend `10/10` файлов (`44/44` тестов) `PASS`, `vite build` `PASS` (`6808` модулей).

### Что блокирует полный выпуск (или требует осознанного решения владельца)
1. **Живая приёмка Instagram (`F-11`, `A02`):** **`BLOCKED`** — код/UI/идемпотентность `UNKNOWN` проверены в jsdom/моках, но нет разрешённого тестового Meta-аккаунта/webhook для живой сквозной проверки.
2. **Живая приёмка ИИ-анализа звонков на RU/TJ выборке (`F-20`, `A49`):** **`BLOCKED`** — очередь `080–082`, PG/PostgREST, Playwright Chromium E2E и `CallAiTab` проверены на моках/staging, но живая оценка точности на реальном Moizvonki + OpenAI на контрольной выборке RU/TJ не выполнялась.
3. **Push-канал `≤ 3000 ms` для `/leads` (`N-02`):** **`NOT_PRESENT / NOT_CLAIMED`** — `/leads` работает через fallback polling (`5000 ms`, P95 `5258.01 ms ≤ 7000 ms`).
4. **Несвязанные pre-existing падения `oxlint` (`17` errors / `822` warnings) и старых тестов полного набора** (классификация в разделе 3).

### Отдельные статусы живых каналов
- **Instagram (`F-11`, `A02`, `A30–A33`):** код и изоляция профилей/черновиков/идемпотентности (`067_instagram_send_idempotency.sql`, `InstagramInterceptorR061`, `InstagramInboxPage`) — `IMPLEMENTED / PASS (jsdom+unit)`, живой Meta API — **`BLOCKED`**.
- **RU/TJ-звонки ИИ (`F-20`, `A48–A49`):** очередь, lease-продление, подтверждение задачи и UI (`080–082`, `CallAiWorkerService`, `CallAiTab`) — `IMPLEMENTED / PASS (PGlite+jsdom+Playwright+PG)`, живая RU/TJ-выборка Moizvonki + OpenAI — **`BLOCKED`**.

---

## 2. Объединённый результат `R09.4F.3` (проверка происхождения и согласованности)

Источник без изменения исходных файлов: [r09_4f3_combined_acceptance.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_combined_acceptance.json) (объединяет [r09_4f3_api_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_api_load_result.json) и [r09_4f3_browser_load_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_4f3_browser_load_result.json)).

- **Подтверждённые метаданные внутри исходных JSON:**
  - `r09_4f3_api_load_result.json` содержит `metadata.timestamp = 2026-12-05T19:52:35.807Z`, `metadata.backendSha = 9268b9fa254694d68896626f4343544142fc255a`, `metadata.frontendSha = 34870040106d21a26a7b5c03bb62190c31fe0381`.
  - `r09_4f3_browser_load_result.json` содержит `runId = mxatxld9b`, `observations = 20`, без встроенного поля `metadata.backendSha`/`frontendSha` (исходный JSON сохранён без дописывания).
- **Сведения отчёта / контекста сессии `R09.4F.3`:** оба прогона выполнены последовательно на одном стенде `tozon-r09-4a-staging` (`PostgreSQL 17.6-alpine` + `PostgREST v12.2.3` + `nginx:1.27-alpine`) при `git rev-parse HEAD`: `9268b9fa254694d68896626f4343544142fc255a` (backend) и `34870040106d21a26a7b5c03bb62190c31fe0381` (frontend). Для будущих прогонов в [verify-r09-4d-browser-load.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4d-browser-load.mjs) добавлен вывод `metadata: { timestamp, backendSha, frontendSha, nodeVersion, platform }`.
- **API Benchmark:** `apiBenchmarkStatus = PASS`, `benchmarkMode = SCALED_2X_FROM_BASELINE`, `baselineVolumeKnown = true`, `scaleSatisfies2x = true`, `warmupDurationMs = 12204.3`, `measurementDurationMs = 60428.2`, `maxReadP95Ms = 214.75`, `totalApiErrorsAndTimeouts = 0`, все инварианты дублей/доступа/вместимости = `0`.
- **Chromium Browser Benchmark:** `status = PASS`, `observations = 20`, `uiAppearP50Ms = 5001.78`, `uiAppearP95Ms = 5258.01`, `uiAppearMaxMs = 5589.58`, `meetsFallbackPollingSla = true`, `meetsPushSla = false`, `historyObservations = 20`, `historyFirstPageP95Ms = 812.74`, `historyWithinReadSla = true`, `backgroundRequests = 13578`, `backgroundErrors = 0`, `consoleErrors = []`, `pageErrors = []`, `api5xx = []`.

---

## 3. Финальная целевая регрессия, сборка frontend и классификация известных падений

| Проверка | SHA | Результат | Детали |
|---|---|---|---|
| **Целевой backend CRM-sales** (`npm.cmd test -- <29 files> --testTimeout=30000`) | `04cd0f9c` | **`PASS`** | **29/29 файлов, 122/122 тестов PASS** (`102.52s`) |
| **Целевой frontend CRM-sales** (`npx.cmd vitest run <10 files> --environment jsdom --testTimeout=15000`) | `34870040` | **`PASS`** | **10/10 файлов, 44/44 тестов PASS** (`45.80s`) |
| **Frontend Production Build** (`npm.cmd --prefix client run build`) | `34870040` | **`PASS`** | `vite build` + `buyer-static-entry.js` (`6808` модулей, `3.04s`) |
| **Frontend Linter** (`npm.cmd --prefix client run lint`) | `34870040` | **`FAIL` (существовавшие)** | `822 warnings, 17 errors` (`331` файл, `1.1s`) — не новые, зафиксированы ещё в [R09_3_REGRESSION_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_3_REGRESSION_REPORT.md) |

### Классификация известных падений полного набора (`R09_3_REGRESSION_REPORT.md`, без новых регрессий R09)
- **Новые падения CRM-sales:** **`0`** (исправленное в R09.3 `071_r09_2_gap01_distribution.test.js` проходит `9/9`).
- **Ошибки окружения (не дефект кода):**
  - `16` файлов backend блокируются `assertSafeTestDatabase` (`FATAL_TEST_DATABASE_IS_PRODUCTION` / `SUPABASE_SERVICE_ROLE_KEY_REQUIRED`), т.к. `.env` указывает на production-ref `yeslzrrcwgcqfxhgbrqk`, а `TEST_DATABASE_URL` не задаётся в обычном прогоне без стенда;
  - `6` файлов backend (`buyer-portal/*.db.test.js`, `acceptance-flow/harness.test.js`) требуют отсутствующую в базовом PGlite схему `buyer_portal_construction`;
  - запуск Vitest без `--environment jsdom` на frontend даёт `ReferenceError: document is not defined`.
- **Существовавшие до R09 (подтверждены на `origin/main` `261018ef` / `27371824`):**
  - `17` файлов backend (`5` без `describe/it`, устаревшие захардкоженные даты в `sales_launch_phase3_5_analytics`, `sales_automation_v1_3`, `smsService`, `smsOutbox*` и др.);
  - `7` файлов frontend (`DealWizardCashDesk`, `income_edit`, `DiscountScheme`, `nonresidential-sales`, `VehicleHandover`, `ApartmentLayoutAppendix`, `ApartmentImageViewer`);
  - `oxlint`: `17` errors / `822` warnings.

---

## 4. Обновлённая итоговая матрица `F-01–F-20`, `N-01–N-03`, `A01–A52`

> Обозначения SHA: `BE-final = 04cd0f9c`, `BE-load = 9268b9fa`, `BE-staging = 9412add5` / `91da0f9c`, `FE = 34870040`.

### 4.1 Требования `F-01–F-20` и `N-01–N-03`

| ID | Требование | Доказательство | SHA | Среда | Результат | Оставшееся ограничение |
|---|---|---|---|---|---|---|
| `F-01` | Каноническая воронка (9 этапов) | `062`/`063`, `leadDomain`, Chromium доска/список | `BE-final` / `BE-load` / `FE` | PGlite + PG 17.6 + Chromium | `PASS` | — |
| `F-02` | Переходы этапов, причины отказа, откат | `062_atomic_stage_transition.test.js`, `fn_update_lead_stage_atomic`, `app_rollback_060_082` | `BE-final` / `BE-load` | PGlite + PG 17.6 + PostgREST | `PASS` | — |
| `F-03` | Фильтры, виды, курсор, счётчики, экспорт, доступ | `064`, `066` (HTTP), `075`, `UsersProjectAccess`, API load `1527` req | `BE-final` / `BE-load` / `FE` | PGlite + jsdom + PG 17.6 | `PASS` | — |
| `F-04` | Карточка на доске | `LeadKanbanView`, Chromium `boardViewVerified=true` | `FE` / `BE-load` | jsdom + Chromium + PG 17.6 | `PASS` | — |
| `F-05` | Жизненный цикл события (outbox, SQL-пути) | `068`, `070`, `071`, `load-test-gap09-n02` (`outboxDoneCount=325`, `0` дублей) | `BE-final` / `BE-load` | PGlite + PG 17.6 (2 proc) | `PASS` | — |
| `F-06` | Источники, UTM, импорт | `intake.contact-link.test.js`, `070`, `webhook_to_db` | `BE-final` / `BE-load` | PGlite + PG 17.6 | `PASS` | Live Google Forms не тестировались |
| `F-07` | Дедупликация и объединение контактов | `075`–`078`, `ContactMergeModal.test.jsx`, откат `MERGED` | `BE-final` / `BE-load` / `FE` | PGlite + jsdom + PG 17.6 | `PASS` | — |
| `F-08` | Проектное автораспределение и курсор | `071_r09_2_gap01_distribution` (9/9), `distribution_pool_run_once` (`49` назн., `0` нарушений) | `BE-final` / `BE-load` | PGlite + PG 17.6 (2 proc) | `PASS` | — |
| `F-09` | Конкурентное назначение (409 CAS) и журнал | `060_pre_release_isolation`, `fn_assign_lead_atomic` (`VERSION_CONFLICT 409`) | `BE-final` / `BE-load` | PGlite + PG 17.6 | `PASS` | — |
| `F-10` | Единая карточка лида + история | `verify-r09-4d-browser-load` (`cardOpenVerified=true`, `historyFirstPageVerified=true` `20/20`) | `BE-load` / `FE` | Chromium + PG 17.6 (2 proc) | `PASS` | — |
| `F-11` | Instagram (права, вложения, идемпотентность, `UNKNOWN`) | `InstagramAccounts`, `InstagramInboxPage`, `InstagramInterceptorR061` (`19/19`), rollback `CONFIRMED`/`UNKNOWN` | `FE` / `BE-load` | jsdom + PG 17.6 | **`PARTIAL`** (`BLOCKED` live Meta) | Нет live Meta API / тестового токена |
| `F-12` | Контакты и звонки (попытка/недозвон/разговор) | `moizvonki.test.js` (7/7), `070` | `BE-final` | Unit + PGlite | **`PARTIAL`** | Live callback Moizvonki не тестировался |
| `F-13` | Точные сроки `due_at`, задачи, отмена при отказе | `076_gap08_task_due_time` (4/4), `TasksPageDueTime` (3/3), rollback exact task | `BE-final` / `BE-load` / `FE` | PGlite + jsdom + PG 17.6 | `PASS` | — |
| `F-14` | SLA (`Asia/Dushanbe`), паузы, эскалация | `070_r09_1_consistency`, `068_outbox_worker` | `BE-final` | PGlite | `PASS` | Длительный cron SLA на live не запускался |
| `F-15` | Единый критерий покупателя (`SIGNED`) | `060`, `075`–`078` | `BE-final` | PGlite | `PASS` | — |
| `F-16` | Аналитика: 4 режима | `gap06_*` (12/12), `ManagerPerformanceView`, [r09_5_1_remaining_pg_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_5_1_remaining_pg_result.json) (`A39`/`A41`/`A43` на PG 17.6) | `BE-final` / `FE` | Unit + jsdom + PG 17.6 | `PASS` | — |
| `F-17` | Формулы аналитики (медиана/P90/P95, когорты) | `gap06_*`, `R09_GAP06_ANALYTICS_FORMULAS.md`, `A39` на PG 17.6 | `BE-final` / `FE` | Unit + jsdom + PG 17.6 | `PASS` | — |
| `F-18` | Drilldown и Excel-экспорт | `gap06_1`, `gap06_2`, `ManagerPerformanceView`, `A43` (1:1 сходимость KPI/drilldown/Excel на PG 17.6) | `BE-final` / `FE` | Unit + jsdom + PG 17.6 | `PASS` | — |
| `F-19` | Конструктор правил `/crm-rules` | `079_gap03_crm_rules_full_cycle`, `079_gap03_1`, `CrmRulesPanel` (2/2) | `BE-final` / `FE` | PGlite + Supertest + jsdom | `PASS` | — |
| `F-20` | ИИ-анализ звонков | `080`–`082` (12/12), `CallAiTab` (7/7), `verify-gap02c-browser-e2e`, `verify-gap02c-call-ai-pg` | `BE-final` / `FE` | PGlite + jsdom + Chromium + PG | **`PARTIAL`** (`BLOCKED` `A49`) | Live Moizvonki + OpenAI на RU/TJ выборке `BLOCKED` |
| `N-01` | Автообновление без потери контекста/черновика | `LeadsAutoRefreshR07` (5/5), `InstagramInboxPage` (11/11), Chromium `N=20` | `FE` / `BE-load` | jsdom + Chromium + PG 17.6 | `PASS` | — |
| `N-02` | SLA P95 при ≥2x нагрузке (2 backend + 10 сессий) | `r09_4f3_combined_acceptance.json`: read P95 `97.26–214.75 ms`, DOM polling P95 `5258.01 ms`, `0` ошибок | `BE-load` / `FE` | PG 17.6 + PostgREST + Chromium | `PASS` (read + polling) | Push ≤ `3000 ms` не заявляется (polling `5000 ms`) |
| `N-03` | Надёжность, outbox, карантин, gate, RPC ACL | `068`, `070`, `071` (5/5), `R09.4F.2` RPC matrix (`401`/`403` + PG `42501`) | `BE-final` / `BE-load` | PGlite + PG 17.6 + PostgREST | `PASS` | — |

### 4.2 Сценарии приёмки `A01–A52` (актуализированная сводка, включая `R09.5.1`)

- **Подтверждены на едином staging `PG 17.6` (`R09.4F.1–R09.5.2`, `BE-final` / `BE-load` / `FE`):**
  - `A01`, `A03`, `A05`, **`A06`** (единый контакт в разных проектах при сохранении проектной изоляции — [r09_5_1_remaining_pg_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_5_1_remaining_pg_result.json)), **`A07`** (однофамильцы с разными телефонами не склеиваются), `A08`, `A10`, `A11`, `A12`, `A13`, `A14`, `A16`, `A19`, `A23`, `A24`, `A28`, `A29`, `A34`, `A35`, `A36`, `A37`, `A38`, **`A39`** (строгая проверка `kpi.firstResponseCount` без подмены `?? 0`: автозадача + системная заметка → `0`; подтверждённая коммуникация `CONNECTED_CALL` с `actor_user_id` менеджера M1 → `1` у M1 и `0` у M1B), **`A41`** (исторический продавец сохранён в сделках и аналитике после переназначения лида), **`A43`** (1:1 сходимость KPI, drilldown и Excel `.xlsx`), `A44`, `A45`, `A46`, **`A50`** (совместимость договоров, графиков рассрочки, платежей и касс через `POST /api/deals` при активных production guard/PKO-триггерах, отклонение двойной продажи `409` и отсутствующей кассы `400`), **`A51`** (полный откат `261018ef` + `nginx` + повторный накат `060–082` — `PASS`), **`A52`** (`2x` профиль от confirmed baseline, API `60s` + Chromium `N=20` — `PASS` для read/polling SLA; push `≤ 3s` не заявляется).
- **Подтверждены в PGlite / Unit / jsdom (`BE-final` / `FE`), без live-БД E2E:**
  - `A04`, `A09` (`PARTIAL` — догрузка большой партии на live `NOT_RUN`), `A15` (гонка `070` `PASS`; перенос задач в браузерном E2E `NOT_RUN`), `A17`, `A18`, `A20`, `A21`, `A22`, `A25`, `A26`, `A27`, `A30`, `A31`, `A32`, `A33`, `A40`, `A42`, `A47`, `A48`.
- **Остаются `NOT_RUN`:** нет (все ранее невыполненные `A06`, `A07`, `A39`, `A41`, `A43`, `A50` пройдены на едином staging `PG 17.6` в `R09.5.1`).
- **Остаются `BLOCKED` (требуют живых ключей/доступов):**
  - `A02` (живой входящий Instagram webhook/Meta API), `A49` (живая оценка точности ИИ-звонков на контрольной выборке RU/TJ с Moizvonki + OpenAI).

---

## 5. Сверка рабочих веток с `origin/main` (только анализ, без merge/rebase)

1. **Отставание от `origin/main`:**
   - В `tozon-backend`: `HEAD..origin/main` пусто (`0` коммитов на `origin/main` поверх точки ответвления `261018ef557e54fbcfd0b31475fcb538c164201f`).
   - В `tozon-crm`: `HEAD..origin/main` пусто (`0` коммитов на `origin/main` поверх `27371824b27b68f9b2ff5420fe3e7ea303982132`).
2. **Конфликты миграций, API, безопасности и финансовых модулей:**
   - **Финансовые модули (`src/modules/finance`, `src/modules/deals`, `src/modules/clients` и `client/src/features/deals`, `client/src/features/finance`):** **`0` изменений** относительно `origin/main` — конфликтов нет.
   - **Миграции (`060`–`082`):** строго аддитивны после `059`; совместимость с реальными `112` таблицами, `121` функцией и `40` триггерами production (`PG 17.6`) подтверждена в `R09.4E.2` / `R09.4E.3` / `R09.4F.1`.
   - **API и безопасность (`src/app.js` +6 строк, `src/middleware/sectionAccess.js` +11/-4, `rollbackWriteGuard.js`, `client/src/App.jsx` +8 строк):** конфликтов с `origin/main` нет; все новые RPC закрыты от `PUBLIC`/`anon`/`authenticated`.
3. **Порядок интеграции:** выполняется владельцем проекта отдельным этапом (merge `feat/crm-sales-completion` → `main` и `a00` → `main` с повторным контрольным прогоном на предрелизном merge-коммите; результаты старых SHA автоматически не переносятся).

---

## 6. Эксплуатационный порядок выпуска, включения и отката

1. **Порядок миграций:**
   - Снять резервную копию БД (`pg_dump`) и убедиться, что фоновые воркеры остановлены.
   - Последовательно применить миграции `060` → `082` (`server/src/db/migrations/060_*.sql` … `082_*.sql`).
   - Проверить закрытие привилегий `anon`/`authenticated`/`PUBLIC` на таблицы и RPC `060`–`082`.
2. **Назначение проектных прав (`ADMIN`, до допуска менеджеров):**
   - Войти под `ADMIN` → «Сотрудники и роли доступа» (`UsersPage`) → кнопка **«Проекты»** (`ProjectAccessModal`).
   - Для каждого менеджера выбрать конкретные ЖК или явно отметить **«Все проекты»** (только для сотрудников с глобальным доступом).
3. **Порядок включения обработчиков (строго после проверки БД и прав):**
   - По умолчанию `OUTBOX_WORKER_ENABLED`, `LEAD_POOL_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED` (а также `crm_outbox_settings.is_enabled`, `lead_distribution_settings.pool_worker_enabled` и `call_ai_settings.is_enabled`) **выключены**.
   - **Outbox-обработчик:** сначала проверить `POST /api/outbox/run-once` (manual override под `ADMIN`), затем включить оба выключателя: `OUTBOX_WORKER_ENABLED=true` и `crm_outbox_settings.is_enabled = true`.
   - **Пул автораспределения (при необходимости):** включить оба выключателя пула — `LEAD_POOL_WORKER_ENABLED=true` и `lead_distribution_settings.pool_worker_enabled = true` (вместе с `lead_distribution_settings.enabled = true` для нужного проекта).
   - **Call AI-обработчик:** включать оба выключателя (`CALL_AI_ANALYSIS_ENABLED=true` и `call_ai_settings.is_enabled = true`) **только** после отдельной живой приёмки `A49` (RU/TJ контрольная выборка).
4. **Порядок аварийного отката (сохранение данных):**
   - Остановить все фоновые воркеры (`OUTBOX_WORKER_ENABLED=false`, `LEAD_POOL_WORKER_ENABLED=false`, `CALL_AI_ANALYSIS_ENABLED=false`).
   - **Обязательная изоляция старого backend и gateway `nginx`:** старый backend `261018ef` не содержит `rollbackWriteGuard`, поэтому его процесс обязан слушать только loopback (`127.0.0.1`) без прямого доступа из клиентской/внешней сети, а весь внешний трафик должен идти строго через [nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf) (блокирующего несовместимую запись кодом `503`). Включение только `APP_ROLLBACK_COMPAT_MODE=true` недостаточно для `261018ef`.
   - Выполнить идемпотентный скрипт [app_rollback_060_082_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_082_preserve_data.sql).
   - Развернуть предыдущий релиз (`261018ef` + `27371824`) за изолированным `nginx`; подробный чеклист — в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
