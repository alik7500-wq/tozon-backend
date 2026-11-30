# GAP-02C: Отчёт о сквозной приёмке ИИ-анализа звонков (`F-20`, `A48`–`A49`)

- **Дата:** 2026-12-01
- **Общий статус `GAP-02C`:** `PARTIAL` (до завершения обязательных проверок в реальной среде PostgreSQL/PostgREST, Playwright Chromium и RU/TJ выборки)
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** обновлён в `GAP-02C.1` (код `calls`/миграций `0643ab8f6a455396eec08ded43afa6121e73497a`, базовые отчёты `a7cae76bed911e237286a53a7664e25371aef6ec`)
- **Ограничение:** `main`, `production`, постоянные обработчики и передача реальных аудиозаписей не включались.

---

## 1. Разделение «Реализовано в стенде» vs «Фактически выполнено»

> PGlite и `jsdom` не являются эквивалентом живой приёмки на реальном PostgreSQL, PostgREST и Chromium.

| Раздел | Сценарий | Реализовано в стенде | Фактически выполнено | Доказательство / Команда |
|---|---|---|---|---|
| 1. Реальный PostgreSQL (2 процесса) | Конкурентный захват (`SKIP LOCKED`), продление/потеря lease, восстановление `ai_completed_at`, истечение последней попытки, параллельный `fn_confirm_call_ai_task`, гонка с отзывом прав/деактивацией, откат по SQL-триггеру (синтетические сущности + `finally` cleanup) | **Да** ([verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs), сценарии 1–8) | `NOT_RUN` (`exit 2`) | `node server/src/scripts/verify-gap02c-call-ai-pg.mjs` -> `{"status":"NOT_RUN","reason":"TEST_DATABASE_URL is not set..."}` |
| 2. PostgREST RPC | Положительный вызов `service_role` + отрицательные `anon` и `authenticated` (`401`/`403`, `404` не считается отказом `EXECUTE`) | **Да** ([verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs), сценарий 9) | `NOT_RUN` | Требуются `TEST_POSTGREST_URL`, `TEST_SERVICE_ROLE_KEY`, `TEST_ANON_KEY`, `TEST_AUTHENTICATED_JWT` |
| 3. Браузерная приёмка (Headless Chromium) | Отдельный headless Chromium (Playwright, без зависимости от `DevToolsActivePort` пользовательского Chrome) против Express+PGlite и Vite с тестовым ИИ-провайдером | **Да** ([verify-gap02c-browser-e2e.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-browser-e2e.mjs)) | `NOT_RUN` (`exit 2`) | `node server/src/scripts/verify-gap02c-browser-e2e.mjs` -> `{"status":"NOT_RUN","reason":"playwright is not installed..."}` |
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
   npx playwright install chromium
   node server/src/scripts/verify-gap02c-browser-e2e.mjs
   ```

---

## 3. Условия допуска к выпуску (Release Gate)
До включения `CALL_AI_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED` и `call_ai_settings.is_enabled = TRUE` в production **обязательно**:
1. Прогон `verify-gap02c-call-ai-pg.mjs` на изолированном staging PostgreSQL + PostgREST с результатом `status: "PASS"` (exit `0`).
2. Прогон `verify-gap02c-browser-e2e.mjs` в headless Chromium с результатом `status: "PASS"` (exit `0`).
3. Письменное разрешение владельца на контрольную выборку звонков (RU, TJ, смешанная речь) и ручная сверка человеком (`A49`).
