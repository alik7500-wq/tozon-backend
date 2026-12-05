# R09.6 — Кандидат выпуска CRM-sales

- **Дата:** 2026-12-06
- **Исходные ветки:**
  - Backend (`feat/crm-sales-completion`): `67dc0d07da1a5f965c53187b3e49d7a9c0ef1d7f`
  - Frontend (`a00`): `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Актуальные `origin/main` (только чтение, не изменялись):**
  - Backend `origin/main`: `80b1b0bc3f338a5025d02d9a00e32a02081cff84` (+`10` коммитов после `261018ef`)
  - Frontend `origin/main`: `3e8050b5db776f03751585dbaf01a6deab94f178` (+`10` коммитов после `27371824`)
- **Точные SHA кандидатов выпуска (`release/r09-crm-sales-candidate`):**
  - **Backend (`alik7500-wq/tozon-backend`, `release/r09-crm-sales-candidate`):** `4dfd3e3922244c36e10ba7e1675bfc5557d7746f` (`60689e95` + запрет внешней отправки `INSTAGRAM_LIVE_SEND_ENABLED=false`)
  - **Frontend (`alik7500-wq/tozon-crm`, `release/r09-crm-sales-candidate`):** `5d5e7ac3175af6667b3633bc3a1f354711f381ad`
- **Production / `main` / постоянные обработчики:** не изменялись и не включались.

---

## 1. Анализ изменений, внесённых в `origin/main` параллельно

- **Конфликты слияния (`git merge-tree` / `ort` merge):** **`0`** в обоих репозиториях.
- **Миграции на `origin/main`:** `supabase/migrations/20261126120000_void_cash_expense_autoconversion.sql` и `20261127100000_resettlement_agreements.sql` (не затрагивают таблицы/RPC `060–082`; датированы до снимка каталога `2026-12-04`).
- **Пересечение по модулям:** на `origin/main` обновлялись `src/modules/deals/deals.repository.js` (FIFO-аллокация просрочки в списке сделок), `finance.repository.js`, `cashflow_excel.service.js`, `apartmentSalesReport.service.js`, `resettlement.router.js`, `smsLanguages.js` и UI переселения/печати ПКО/финансов. Конфликтов с `060–082` и `RLS`/`GRANT` не выявлено; влияние на рабочий контракт `deals.repository.js` повторно проверено в `A50` на staging `PG 17.6`.

---

## 2. Верификация кандидатов выпуска (`60689e95` + `5d5e7ac3`)

| Проверка | SHA | Результат | Детали |
|---|---|---|---|
| **Целевой backend CRM-sales** (`29` файлов) | `60689e95` | **`PASS`** | **29/29 файлов, 122/122 тестов PASS** (`138.34s`) |
| **Новые тесты `origin/main` (finance/resettlement)** (`4` файла) | `60689e95` | **`PASS`** | **4/4 файлов, 22/22 тестов PASS** (`7.73s`) |
| **Целевой frontend CRM-sales + `ResettlementsPage`** (`11` файлов) | `5d5e7ac3` | **`PASS`** | **11/11 файлов, 45/45 тестов PASS** (`38.95s`) |
| **Frontend Production Build** (`vite build` + `buyer-static-entry.js`) | `5d5e7ac3` | **`PASS`** | **6809 модулей**, `built in 4.91s` |
| **Staging PG 17.6 Smoke: контракты и RPC ACL** (`verify-r09-4f1-contract-run.mjs`) | `60689e95` | **`PASS`** | `2x` сидинг, RPC (`service_role` `200`, `anon` `401`/`42501`, `authenticated` `403`/`42501`, PG `42501`), `0` остаточных строк |
| **Staging PG 17.6 Smoke: `A06/A07/A39/A41/A43/A50`** ([r09_6_rc_remaining_smoke.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_rc_remaining_smoke.json)) | `60689e95` | **`PASS`** | `A06`/`A07` `PASS`, `A39` (`firstResponseCount`: `0 -> 1` M1, `0` M1B), `A41` `PASS`, `A43` `PASS` (KPI/drilldown/Excel 1:1), `A50` (`POST /api/deals` на объединённом `deals.repository.js` при guard/PKO-триггерах `201`, `409`, `400`) |
| **Запрет внешней отправки Instagram и затронутые тесты** (`R09.6.1`, `10` файлов) | `4dfd3e39` | **`PASS`** | **10/10 файлов, 56/56 тестов PASS** (`22.52s`): `INSTAGRAM_LIVE_SEND_ENABLED=false` (default) → `503 INSTAGRAM_LIVE_SEND_DISABLED`, `0` вызовов Meta даже при включённых `sync`/`inbox` |
| **Полный staging-цикл отката на актуальном `main`** (`80b1b0bc` + `3e8050b5` за `nginx`) | `4dfd3e39` | **`PASS`** | [r09_6_1_rollback_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_result.json): `nginx -t` OK, `200|DIRECT_BLOCKED`, `GET /api/deals` `200` (`paid_amount_minor=25000000`), `14` маршрутов записи → `503`, повторное обновление `060–082` `PASS` |
| **Очистка staging БД и снос стека** | — | **`PASS`** | `leads=0`, `projects=0`, `users=0`, `deals=0`, `payments=0`, `contacts=0`; `tozon-r09-4a-staging` удалён (`down -v`) |

### Раздельные выключатели Instagram (`R09.6.1`, все `false` по умолчанию до `A02`)
- `sync` / `inbox`: `INSTAGRAM_LIVE_INBOX_ENABLED=false` (`instagram-live.repository.js`)
- `OAuth`: `INSTAGRAM_OAUTH_ENABLED=false` (`instagram.router.js`)
- `webhook`: `INSTAGRAM_WEBHOOK_INGEST_ENABLED=false` (`instagram-ingest-gated.router.js`)
- `send`: `INSTAGRAM_LIVE_SEND_ENABLED=false` (`instagram-send.service.js`, проверяется до вызова Meta и записи в БД, возвращает `503 INSTAGRAM_LIVE_SEND_DISABLED`)

---

## 3. Порядок выпуска, проектных прав, резервной копии и отката

1. **Проверка резервной копии (до миграций):**
   - Остановить фоновые обработчики (`OUTBOX_WORKER_ENABLED=false`, `LEAD_POOL_WORKER_ENABLED=false`, `CALL_AI_ANALYSIS_ENABLED=false`).
   - Выполнить `pg_dump` production БД и проверить восстановление дампа в отдельную одноразовую БД с контрольным подсчётом строк ключевых таблиц.
2. **Порядок миграций и выкладки:**
   - Применить `060` → `082` (`server/src/db/migrations/060_*.sql` … `082_*.sql`).
   - Проверить закрытие `PUBLIC`/`anon`/`authenticated` `EXECUTE` на функции и таблицы `060–082`.
   - Выложить backend (`4dfd3e3922244c36e10ba7e1675bfc5557d7746f`) и frontend (`5d5e7ac3175af6667b3633bc3a1f354711f381ad`) с выключенными воркерами.
3. **Назначение проектных прав (`ADMIN`, до работы менеджеров):**
   - Под `ADMIN` → «Сотрудники и роли доступа» (`UsersPage`) → «Проекты» (`ProjectAccessModal`) назначить каждому менеджеру конкретные ЖК либо явно отметить «Все проекты».
4. **Включение обработчиков и режим живых каналов:**
   - Outbox-воркер: проверить `POST /api/outbox/run-once` (manual override под `ADMIN`), затем включить оба флага: `OUTBOX_WORKER_ENABLED=true` и `crm_outbox_settings.is_enabled = true`.
   - Пул автораспределения (по необходимости): включить оба выключателя пула — `LEAD_POOL_WORKER_ENABLED=true` и `lead_distribution_settings.pool_worker_enabled = true` (вместе с `enabled = true` по проекту).
   - **Instagram (`INSTAGRAM_LIVE_SEND_ENABLED=false`, `INSTAGRAM_LIVE_INBOX_ENABLED=false`, `INSTAGRAM_OAUTH_ENABLED=false`, `INSTAGRAM_WEBHOOK_INGEST_ENABLED=false`) и Call AI (`CALL_AI_ANALYSIS_ENABLED=false`, `call_ai_settings.is_enabled=false`) оставить ВЫКЛЮЧЕННЫМИ до отдельной живой приёмки `A02` / `A49`.**
5. **Аварийный откат (с сохранением данных, единственная точная пара отката):**
   - Остановить воркеры.
   - Изолировать процесс предыдущего релиза (backend `80b1b0bc3f338a5025d02d9a00e32a02081cff84`, frontend `3e8050b5db776f03751585dbaf01a6deab94f178`) строго на `127.0.0.1` без прямого доступа извне и направить весь трафик через [nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf) (`503` на несовместимые записи).
   - Выполнить идемпотентный скрипт [app_rollback_060_082_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_082_preserve_data.sql).

---

## 4. Оставшиеся ограничения

- **Live Instagram (`F-11`, `A02`):** **`BLOCKED`** — нет разрешённого тестового Meta-аккаунта/webhook для живой сквозной проверки.
- **Live ИИ-звонки RU/TJ (`F-20`, `A49`):** **`BLOCKED`** — нет разрешения/контрольной RU/TJ-выборки Moizvonki + OpenAI.
- **Push-канал `≤ 3000 ms` для `/leads` (`N-02`):** не используется (работает fallback polling `5000 ms`, P95 `5258.01 ms ≤ 7000 ms` подтверждён в `R09.4F.3`).
- **Pre-existing `oxlint` (`17` errors / `822` warnings) и старые непрофильные тесты полного набора** — без изменений в рамках R09.
