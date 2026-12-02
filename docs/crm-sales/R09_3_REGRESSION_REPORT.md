# R09.3: Отчёт о регрессионном прогоне и оставшихся блокерах выпуска TOZON CRM

- **Дата прогона:** 2026-12-02
- **Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** `a4ac12fd8ee3ac351122435aee152f824ca0c147` (после исправления `071_r09_2_gap01_distribution.test.js` — новый коммит R09.3)
- **Рабочее дерево backend:** до коммита R09.3 — модифицированы `058_marketing_commission_calculation_only.sql` и `rollback_058_...sql`, untracked `data/`, `public/`, `uploads/`, `scratch_*.js`, `scripts/` (не затрагивались в R09.3)
- **Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381` (без изменений кода; в рабочем дереве `M src/features/instagram/__tests__/InstagramInboxPage.test.jsx` и untracked `public/*.png`)
- **Окружение:** Windows x64, Node `v24.18.0`, без `TEST_DATABASE_URL` / `TEST_SUPABASE_URL` / запущенного Docker Desktop; production-ключи для запуска старых тестов не подставлялись.

---

## 1. Сводка выполненных прогонов

| Проверка | Команда | Итог | Детали PASS / FAIL / SKIP |
|---|---|---|---|
| **Целевой backend CRM-sales (набор 1)** | `npm.cmd --prefix server test -- ...` (17 активных файлов: распределение `071`, `068`, `070`, `071` outbox, `075`, `076`, `079`, `079.1`, `080`–`082`, `moizvonki`, `060`, `061`, `077`, `rollbackWriteGuard`, `load_test_gap09_n02`) | **`PASS`** | **17/17 files, 77/77 tests PASS** (`56.52s`) |
| **Целевой backend CRM-sales (набор 2)** | `npm.cmd --prefix server test -- ...` (`062`, `066`, `075_gap05`, `078`, `intake.contact-link`, `gap06`, `gap06_1`, `gap06_2`) | **`PASS`** | **8/8 files, 30/30 tests PASS** (`20.82s`) |
| **Целевой frontend CRM-sales** | `npx.cmd --prefix client vitest run --environment jsdom --testTimeout=15000 ...` (`LeadsAutoRefreshR07`, `UsersProjectAccess`, `InstagramAccounts`, `InstagramInboxPage`, `InstagramInterceptorR061`, `TasksPageDueTime`, `CrmRulesPanel`, `CallAiTab`, `ManagerPerformanceView`, `ContactMergeModal`) | **`PASS`** | **10/10 files, 44/44 tests PASS** (`LeadsAutoRefreshR07` `5/5`, `TasksPageDueTime` `3/3`, `CallAiTab`+`ManagerPerformanceView` `8/8`, остальные `28/28`) |
| **Playwright Chromium E2E (ИИ-звонки)** | `node server/src/scripts/verify-gap02c-browser-e2e.mjs` | **`PASS`** | `{"status":"PASS","scenario":"playwright_headless_e2e_real_router_and_worker","taskCount":1}` |
| **Frontend Production Build** | `npm.cmd --prefix client run build` | **`PASS`** | `vite build` + `buyer-static-entry.js` (`14.57s`, 6808 modules) |
| **Frontend Linter (`oxlint`)** | `npm.cmd --prefix client run lint` | **`FAIL`** | `822 warnings, 17 errors` (331 файл, `2.0s`; backend-линтер в `server/package.json` не настроен) |
| **Полный backend (`server`)** | `npm.cmd --prefix server test -- --testTimeout=30000 --hookTimeout=30000` | **`PARTIAL/FAIL`** | **235 files: 195 passed, 40 failed** (`1707 passed, 95 failed, 95 skipped, 1 unhandled error`, `451.87s`) — разбор ниже |
| **Полный frontend (`client`)** | `npm.cmd --prefix client test -- --environment jsdom` | **`PARTIAL/FAIL`** | **100 files: 91 passed, 9 failed** (`468 passed, 31 failed`, `145.14s`; без `--environment jsdom` падает 55 файлов с `ReferenceError: document is not defined`) |

---

## 2. Разбор падений и исправленные дефекты

### 2.1. Исправленная проблема CRM-sales
- **`server/src/modules/leads/__tests__/071_r09_2_gap01_distribution.test.js` (3/9 упали при первом прогоне, исправлено):**
  - **Причина:** захардкоженная дата `WORKING_HOUR_ISO = '2026-11-27T06:00:00.000Z'` стала прошедшей относительно текущей даты `2026-12-02`, из-за чего `pool_next_retry_at = NOW()` оказывался больше `p_now`.
  - **Исправление:** `WORKING_HOUR_ISO` вычисляется динамически как ближайший будущий будний день (`06:00 UTC`). Повторный прогон: **9/9 PASS**.

### 2.2. Таймауты под параллельной нагрузкой (не являются функциональным дефектом)
- `client/src/features/leads/__tests__/LeadsAutoRefreshR07.test.jsx` (5s timeout при общем прогоне -> **5/5 PASS** изолированно за `4.15s`)
- `client/src/features/tasks/__tests__/TasksPageDueTime.test.jsx` (5s timeout в параллельном наборе -> **3/3 PASS** за `505ms`)
- `client/src/features/buyer/BuyerDashboard.test.jsx` (**7/7 PASS** изолированно за `305ms`)

### 2.3. Существовавшие ошибки и ошибки тестового окружения (подтверждено на базовых ветках)
1. **Защита от production-БД (16 файлов backend):** 13 тестов с `FATAL_TEST_DATABASE_IS_PRODUCTION`, 2 с `SUPABASE_SERVICE_ROLE_KEY_REQUIRED`, `smsRouter.test.js` (`503`). В `.env` указан production ref `yeslzrrcwgcqfxhgbrqk`, и `assertSafeTestDatabase` корректно блокирует выполнение в `NODE_ENV=test` без `TEST_DATABASE_URL`. Подтверждено на `origin/main` (`261018e`): `deal_payment_canonical.test.js` и `sales_launch_*` падают аналогично.
2. **Отсутствие схемы `buyer_portal_construction` (6 файлов backend):** `buyer-portal/*.db.test.js` и `acceptance-flow/harness.test.js`.
3. **Устаревшие даты / старые тесты без Vitest-набора (17 файлов backend):**
   - 5 файлов не содержат `describe/it` (`finance_categories_reconciliation.test.js`, `ai360GenerationService.test.js`, `skyboxAiProvider.test.js`, `skyboxApiClient.test.js`, `smsLanguages.test.js`);
   - `sales_launch_phase3_5_analytics.test.js` (`overdueTasksCount` 2 vs 1 — дата в моках истекла на 2026-12-02) и `sales_automation_v1_3.test.js` (прошлый период требует `reason`) — подтверждено идентичное падение на `origin/main` (`261018e`);
   - `smsService.test.js`, `smsOutbox*.test.js` (просроченные даты встреч/платежей на 2026-12-02);
   - `sales_launch_phase2_leads_pool.test.js`, `sales_launch_phase3_6_automation.test.js`, `sales_launch_phase3_7_1_analytics.test.js`, `customerPkoRepository.test.js`, `restrictedFinance.test.js`.
4. **Существовавшие падения frontend на `origin/main` (`2737182`, 7 файлов):**
   - Подтверждено на `origin/main`: `DealWizardCashDesk.test.jsx` (`10/10` — `useAuth must be used within an AuthProvider` в `DealSalesSourceBlock`), `income_edit.test.jsx` (`1/2` — нет кнопки `Редактировать ПКО (Админ)`);
   - А также `DiscountScheme.test.jsx`, `nonresidential-sales.test.jsx`, `VehicleHandover.test.jsx`, `ApartmentLayoutAppendix.test.jsx`, `ApartmentImageViewer.test.jsx` (не относятся к доработкам CRM-sales R09).

---

## 3. Обязательные блокеры выпуска перед `R09.4` (NOT_RUN / BLOCKED)

1. **Реальный PostgreSQL / PostgREST и двухпроцессные сценарии (`NOT_RUN`, exit `2`):**
   - Локально не запущен Docker Desktop daemon, отсутствуют `psql`/`supabase`, не заданы `TEST_DATABASE_URL` / `TEST_SUPABASE_URL`.
   - Требуется прогон на staging: `verify-gap01-two-process-pg.mjs`, `verify-gap02c-call-ai-pg.mjs`, `verify-gap07-rollback-pg.mjs` (и миграций `060`–`082` + `GRANT`/`RLS`).
2. **Нагрузка `N-02` / `A52` и браузерные задержки (`NOT_RUN`, exit `2`):**
   - `load-test-gap09-n02.mjs` (`API_BENCHMARK` + проверка `2x` от фактического `--baseline-leads` + замер задержки UI в реальном браузере).
3. **Фактическая защищённая точка отката (`NOT_RUN`):**
   - Реальный запуск базового релиза `261018ef` + `27371824` за `nginx-rollback-060-074.conf` с `APP_ROLLBACK_COMPAT_MODE=true` после `app_rollback_060_074_preserve_data.sql`.
4. **Живые внешние каналы и RU/TJ приёмка (`BLOCKED`):**
   - Живая переписка Meta/Instagram (`F-11`, `A02`);
   - Живая загрузка Moizvonki + OpenAI + контрольная ручная сверка RU/TJ (`F-20`, `A49`).
