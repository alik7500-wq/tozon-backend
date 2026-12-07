# R09.8 — Отчёт об интеграции CRM-sales с исправлениями безопасности R10–R15

## 1. Итог и статус

- **Задача:** `R09.8` — подготовка интеграции кандидатов CRM-sales (`R09.7`) с готовыми исправлениями безопасности трека `R10–R15`.
- **Резервное копирование production:** **`SKIPPED_BY_OWNER`** (пропущено по прямому указанию владельца в рамках этапа `R09.8`; **не засчитано как `PASS`** и остаётся обязательным шагом перед любым выкатом в production).
- **Ограничения соблюдены:** `production`, `main`, пароли, права живой БД, деплой и фоновые воркеры не изменялись.
- **Статус интеграционного кандидата:** **`INTEGRATION_VERIFIED (BACKUP_SKIPPED_BY_OWNER)`** — интеграционные ветки собраны без конфликтов и без посторонних незавершённых фич; все проверки на одноразовом `PostgreSQL 17.6` + `PostgREST v12.2.3`, целевая регрессия и сборка frontend выполнены успешно.

---

## 2. Проверенные ветки трека R10–R15 и состав интеграции

### Включено в интеграцию (`integration/r09-8-crm-sales-with-r10`)

| Компонент | Базовый кандидат CRM-sales (`release/r09-crm-sales-candidate`) | Ветка безопасности R10–R15 | Итоговый SHA интеграционной ветки (`integration/r09-8-crm-sales-with-r10`) | Примечание |
|---|---|---|---|---|
| **Backend (`server`)** | `4dfd3e3922244c36e10ba7e1675bfc5557d7746f` | `origin/fix/r10-supabase-access` = `825bbe426a4767c592f5bd75021e401a33aeac0a` | `470e1bddf74fd213b74b25f96b1bb311afeeb61b` | Merge без конфликтов (`45920b707ad6e546ccd9f9a7a84a375b608f1d86`) + коммит `470e1bddf74fd213b74b25f96b1bb311afeeb61b` (`verify-r09-5-1-remaining-pg.mjs`: передача `anonKey` в `SUPABASE_KEY`, чтобы выполнялась проверка fail-closed `SUPABASE_KEY !== SUPABASE_SERVICE_ROLE_KEY`). |
| **Frontend (`client`)** | `5d5e7ac3175af6667b3633bc3a1f354711f381ad` | `origin/fix/r11-authorized-3d-refresh` = `28bf8b3dc12610ac48c0933caae1484a76cdee9a` | `51794c0706db0bf8d5c32f04e82cf90ec6960183` | Merge без конфликтов (`ort`). |

Коммиты безопасности в составе `origin/fix/r10-supabase-access`:
- `825bbe4` — `Stage R11 default grants and project-scoped inventory`
- `125109c` — `Verify secure server access fails closed`
- `73558a3` — `Prepare staged containment for Supabase client permissions`

Коммит безопасности в составе `origin/fix/r11-authorized-3d-refresh`:
- `28bf8b3` — `Refresh 3D inventory through authorized CRM API`

### Исключено (посторонние / незавершённые функции)
- `origin/codex/r14-manual-notifications-fixes`:
  - `server`: `2ecedad1ec77ca01048327f0806ddbd171657791`
  - `client`: `310a7db25e8c90a42dccdf540223bbd5fd476da8`

---

## 3. Проверка на одноразовом стенде PostgreSQL 17.6 + PostgREST v12.2.3

Стенд `tozon-r09-4a-staging` (`PostgreSQL 17.6` + `PostgREST v12.2.3` + `nginx:1.27-alpine`) развёрнут с нуля через `init-r09-4a-staging.mjs` (`060–082` `23/23` миграции, `121` функция, `40` триггеров), после чего последовательно применены:
1. `ops/r11/stop-default-client-grants.sql` (`R11-A`)
2. `ops/r10/restrict-sensitive-data.sql` (`R10` — 12 таблиц + 6 функций)
3. `ops/r11/restrict-remaining-tables.sql` (`R11-C` — 15 таблиц)

### 3.1. Аудит ACL и привилегий в PostgreSQL
- `OPEN_TABLES_FOR_ANON_AUTH = 0` (проверены все 27 таблиц `R10` + `R11-C` и 10 таблиц `060–082`).
- `OPEN_SEQUENCES_FOR_ANON_AUTH = 0`.
- `SERVICE_ROLE_MISSING_PRIVS = 0`.
- **RPC-аудит (10 функций: 6 `R10` + 4 `060–082`):** у всех 10 функций `pub_exec = f`, `anon_exec = f`, `auth_exec = f`, `srv_exec = t`.

### 3.2. Проверка HTTP-отказа через PostgREST (`PGRST_R10_R11_DENIAL`)
| Таблица | `anon` | `authenticated` |
|---|---|---|
| `users` | `401` | `403` |
| `leads` | `401` | `403` |
| `deals` | `401` | `403` |
| `payments` | `401` | `403` |
| `projects` | `401` | `403` |
| `units` | `401` | `403` |

### 3.3. Работа серверного `service_role` и ключевых CRM-сценариев под guard-триггерами
- `SUPABASE_SERVER_ACCESS=service_role` работает в fail-closed режиме (`SUPABASE_SERVICE_ROLE_KEY !== SUPABASE_KEY`).
- `verify-r09-4f1-contract-run.mjs`: **`PASS`** (`cleanupErrors: []`, все `leftovers: 0`).
- `verify-r09-5-1-remaining-pg.mjs` -> **`PASS`** (результат сохранён в [r09_8_int_remaining_smoke.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_8_int_remaining_smoke.json)):
  - `A06_crossProjectContactAndIsolation`: `PASS`
  - `A07_namesakesSeparateContacts`: `PASS`
  - `A39_autoActionsExcludedFromFirstResponse`: `PASS` (`managerId: 22`, `otherManagerId: 24`, `firstResponseCountBefore: 0`, `firstResponseCountAfter: 1`, `otherManagerFirstResponseCountAfter: 0`)
  - `A41_historicalSellerPreservedAfterReassign`: `PASS`
  - `A43_kpiDrilldownExcelConvergence`: `PASS` (`kpiNewLeads: 5`, `drillNewLeadsTotal: 5`, `kpiDealsCount: 1`, `drillDealsTotal: 1`, `kpiSalesVolume: 500000`, `excelSheets: 3`)
  - `A50_dealsSchedulesPaymentsCashDesksGuards`: `PASS` (`dealId: 218`, `schedulesCount: 4`, `paymentAmountMinor: 10000000`, `doubleSaleRejectedStatus: 409`, `missingCashDeskRejectedStatus: 400`)

### 3.4. Очистка стенда
- Проверка остатков после smoke-прогонов: `leads=0`, `projects=0`, `users=0`, `deals=0`, `payments=0`, `contacts=0`.
- Docker-стек `tozon-r09-4a-staging` остановлен и удалён (`down -v`).

---

## 4. Затронутая регрессия и сборка frontend

- **Backend (`470e1bddf74fd213b74b25f96b1bb311afeeb61b`):** **41/41 файл, 187/187 тестов `PASS`** (`163.61s`), включая:
  - `ops/r10/check-access.test.js` (`1/1`)
  - `ops/r10/server-access.test.js` (`4/4`)
  - `ops/r11/check-access.test.js` (`2/2`)
  - 29 файлов регрессии CRM-sales
  - 5 файлов Instagram gate
  - 4 файла finance/resettlement
- **Frontend (`51794c0706db0bf8d5c32f04e82cf90ec6960183`):** **12/12 файлов, 46/46 тестов `PASS`** (в параллельном прогоне 11/12 файлов `43/43` `PASS` — `CallAiTab.test.jsx` получил 3 таймаута `waitFor` под нагрузкой `148.67s`; при изолированном прогоне `CallAiTab.test.jsx` прошёл **7/7** за `5.75s` / `1.08s` тестов; в наборе также `useScene3D.test.jsx` `1/1` и `ResettlementsPage.test.jsx` `1/1`).
- **Сборка Frontend (`51794c0706db0bf8d5c32f04e82cf90ec6960183`):** `vite build && node scripts/buyer-static-entry.js` — **`PASS`** (`6765 modules transformed`, `built in 6.20s`).

---

## 5. Следующие обязательные шаги перед выпуском в production

1. Выполнить свежий `pg_dump` и проверить `pg_restore` на изолированном стенде (на этапе `R09.8` статус **`SKIPPED_BY_OWNER`**).
2. Накатить SQL-ограничения безопасности `R11-A`, `R10`, `R11-C` и миграции `060–082` в согласованном порядке на production с обязательной проверкой `SUPABASE_SERVER_ACCESS=service_role` и отсутствия доступа `anon`/`authenticated`.
3. Слить `integration/r09-8-crm-sales-with-r10` в `main` только после подтверждения резервной копии и готовности окна выката.
