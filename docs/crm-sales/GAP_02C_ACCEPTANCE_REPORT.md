# GAP-02C: Отчёт о сквозной приёмке ИИ-анализа звонков (`F-20`, `A48`–`A49`)

- **Дата:** 2026-12-01
- **Общий статус `GAP-02C`:** `PARTIAL` (Playwright Chromium E2E и изолированные автотесты `PASS`; реальный PostgreSQL/PostgREST `NOT_RUN` [`exit 2`] за отсутствием `TEST_DATABASE_URL`; живая RU/TJ выборка `A49` `BLOCKED`)
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** обновлён в `GAP-02C.2` (база `6130206b0129eae2206009556051a370ee727dce`)
- **Ограничение:** `main`, `production`, постоянные обработчики и передача реальных аудиозаписей не включались.

---

## 1. Разделение «Реализовано в стенде» vs «Фактически выполнено»

> PGlite и `jsdom` не являются эквивалентом живой приёмки на реальном PostgreSQL, PostgREST и Chromium.

| Раздел | Сценарий | Реализовано в стенде | Фактически выполнено | Доказательство / Команда |
|---|---|---|---|---|
| 1. Реальный PostgreSQL (2 процесса) | Конкурентный захват (`SKIP LOCKED`), продление/потеря lease, восстановление через `CallAiWorkerService` (`0` вызовов ИИ), истечение последней попытки, параллельный `fn_confirm_call_ai_task`, раздельные гонки отзыва (`fn_set_user_project_access` + `can_view=TRUE`) и деактивации, откат по SQL-триггеру (`INSERT tasks` до `RAISE EXCEPTION`), проверка cleanup без подавления | **Да** ([verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs), сценарии 1–8) | `NOT_RUN` (`exit 2`) | `node server/src/scripts/verify-gap02c-call-ai-pg.mjs` -> `{"status":"NOT_RUN","reason":"TEST_DATABASE_URL is not set (requires isolated disposable test PostgreSQL)"}` |
| 2. PostgREST RPC | Положительный вызов `service_role` + отрицательные `anon` и `authenticated` (`401`/`403`, `404` не считается отказом `EXECUTE`) | **Да** ([verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs), сценарий 9) | `NOT_RUN` | Требуются `TEST_POSTGREST_URL`, `TEST_SERVICE_ROLE_KEY`, `TEST_ANON_KEY`, `TEST_AUTHENTICATED_JWT` |
| 3. Браузерная приёмка (Headless Chromium) | Отдельный headless Chromium (Playwright) против реального `createCallsRouter` + `CallAiWorkerService` + `PGlite` + Vite (`client`), стабы только для внешних Moizvonki/OpenAI/audio и test auth/leads | **Да** ([verify-gap02c-browser-e2e.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-browser-e2e.mjs)) | **`PASS`** (`exit 0`) | `node server/src/scripts/verify-gap02c-browser-e2e.mjs` -> `{"status":"PASS","scenario":"playwright_headless_e2e_real_router_and_worker","taskCount":1}` |
| 4. Изолированные автотесты (не эквивалент live) | Модульные и интеграционные проверки backend (`080`–`082`, `moizvonki.test.js`) и UI (`CallAiTab.test.jsx`, `vite build`) | **Да** | `PASS` (PGlite / `jsdom` / моки) | `npm.cmd --prefix server test -- ...` (**19/19 PASS**); `CallAiTab.test.jsx` (**7/7 PASS**); `vite build` (`PASS`) |
| 5. Живые каналы и RU/TJ (`A49`) | Живая загрузка Moizvonki, реальный OpenAI, ручная сверка человеком RU/TJ/смешанной речи | Не применимо без разрешения | `BLOCKED` | Нет разрешения владельца на передачу реальных записей в OpenAI, нет контрольной выборки RU/TJ |

---

## 2. Команды запуска воспроизводимого приёмочного стенда (когда доступна среда)
1. **Real PostgreSQL (2 процесса) + PostgREST:**
   ```bash
   TEST_DATABASE_URL="postgres://..." \
   TEST_POSTGREST_URL="https://..." \
   TEST_SERVICE_ROLE_KEY="..." \
   TEST_ANON_KEY="..." \
   TEST_AUTHENTICATED_JWT="..." \
   node server/src/scripts/verify-gap02c-call-ai-pg.mjs
   ```
   Скрипт возвращает код `0` **только** при прохождении всех 9 сценариев и всех трёх ролей PostgREST (`service_role`, `anon`, `authenticated`), и код `2` при неполной среде.
2. **Playwright Headless Chromium E2E:**
   ```bash
   npm --prefix server install -D playwright
   npx --prefix server playwright install chromium
   node server/src/scripts/verify-gap02c-browser-e2e.mjs
   ```

---

## 3. Условия допуска к выпуску (Release Gate)
До включения `CALL_AI_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED` и `call_ai_settings.is_enabled = TRUE` в production **обязательно**:
1. Прогон `verify-gap02c-call-ai-pg.mjs` на изолированном staging PostgreSQL + PostgREST с результатом `status: "PASS"` (exit `0`).
2. Прогон `verify-gap02c-browser-e2e.mjs` в headless Chromium с результатом `status: "PASS"` (exit `0`).
3. Письменное разрешение владельца на контрольную выборку звонков (RU, TJ, смешанная речь) и ручная сверка человеком (`A49`).
