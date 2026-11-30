# GAP-02C: Отчёт о сквозной приёмке ИИ-анализа звонков (`F-20`, `A48`–`A49`)

- **Дата:** 2026-12-01
- **Контрольный Frontend (`alik7500-wq/tozon-crm`, ветка `a00`):** `34870040106d21a26a7b5c03bb62190c31fe0381`
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** `7d1e84db3e95adafa10ddf647185292e56da30fe` (код: `0643ab8f6a455396eec08ded43afa6121e73497a`)
- **Среда выполнения:** Windows, Node.js `v24.18.0`, PGlite `0.5.8` + Supertest + Vitest (`jsdom`), `vite build`. Локальный Docker daemon не запущен, `psql` отсутствует, `TEST_DATABASE_URL` не задан, `chrome_devtools` remote debugging (`DevToolsActivePort`) не активен.
- **Ограничение:** `main`, `production`, постоянные обработчики и передача реальных аудиозаписей не включались.

---

## 1. Сводная матрица приёмки

| Раздел | Сценарий | Среда | Статус | Доказательство / Причина |
|---|---|---|---|---|
| 1. Подготовка | Проверка контрольных SHA, чтение `CURRENT_TASK.md`, `HANDOFF_R09.md`, `R09_GAP02A_CALL_AI_RUNBOOK.md` | Локальный workspace | `PASS` | `git rev-parse HEAD`, файлы прочитаны |
| 1. Подготовка | Цепочка миграций `038`, `060`, `066`, `080`–`082` в изолированной БД | PGlite `0.5.8` | `PASS` (PGlite) | `080`–`082` тесты накатывают всю цепочку без ошибок |
| 1. Подготовка | Цепочка миграций `060`–`082` на реальном PostgreSQL | Real PostgreSQL | `NOT_RUN` | Нет запущенного PostgreSQL / Docker daemon / `TEST_DATABASE_URL` |
| 2. Реальный PG (2 процесса) | Два процесса одновременно (`SKIP LOCKED`), продление lease, потеря lease, восстановление `ai_completed_at`, истечение последней попытки, параллельный `fn_confirm_call_ai_task`, отзыв прав, триггер отката, PostgREST `anon`/`authenticated` | Real PostgreSQL + PostgREST (`verify-gap02c-call-ai-pg.mjs`) | `NOT_RUN` | Скрипт [verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs) запущен, вернул `NOT_RUN: TEST_DATABASE_URL is not set` |
| 2. Эквивалент в PGlite + моки | Очередь `QUEUED`→`READY`, `NOT_CONFIGURED`/`NO_RECORDING`, `429`/`PROVIDER_UNCERTAIN`/невалидный JSON, потеря/продление lease, восстановление без повторного OpenAI, параллельное подтверждение, откат по SQL-триггеру, потоковый лимит аудио, проверка `fragment_ref`, права и `403`/`409` | PGlite + Supertest + моки OpenAI/Moizvonki | `PASS` (PGlite/моки) | `080` (4/4), `081` (5/5), `082` (3/3), `moizvonki.test.js` (7/7) = **19/19 PASS** |
| 3. Браузерный E2E | Живой Chrome на тестовом контуре (`localhost:4099` + `localhost:5179`) | Chrome DevTools MCP | `BLOCKED` | Локальный тестовый контур был поднят, но `chrome_devtools` не подключился (`ENOENT DevToolsActivePort`, не включён remote debugging в Chrome) |
| 3. Эквивалент UI в jsdom | Постановка, `QUEUED`/`PROCESSING`→`READY`, фрагменты, ограничения, редактируемая форма подтверждения, потеря ответа без дублей, смена лида/вкладки, `403` без восстановления поздним `200`, polling и очистка таймеров | Vitest `jsdom` + моки `api` + `vite build` | `PASS` (jsdom/build) | `CallAiTab.test.jsx` (**7/7 PASS**), `vite build` (`PASS` на SHA `34870040`) |
| 4. Живые каналы и RU/TJ (`A49`) | Живая загрузка Moizvonki, реальный OpenAI Whisper/Chat, ручная сверка RU/TJ/смешанной речи человеком | Staging Moizvonki + OpenAI + контрольная выборка | `BLOCKED` | Отсутствует зафиксированное разрешение владельца на передачу реальных записей в OpenAI, нет тестовой выборки и ключей в безопасном контуре |

---

## 2. Дефекты и замечания
- Блокирующих дефектов кода, требующих правки в рабочих ветках, при выполнении доступных проверок в PGlite и jsdom не выявлено.
- Зафиксированы **средовые блокеры приёмки**:
  1. Отсутствует доступный экземпляр тестового PostgreSQL / PostgREST (`TEST_DATABASE_URL`, Docker daemon не запущен).
  2. Отсутствует подключение Chrome DevTools MCP (`DevToolsActivePort`).
  3. Отсутствуют разрешение владельца и тестовая выборка RU/TJ звонков для живого прогона OpenAI + Moizvonki (`A49`).

---

## 3. Условия допуска к выпуску (Release Gate)
До включения `CALL_AI_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED` и `call_ai_settings.is_enabled = TRUE` в production **обязательно**:
1. Накатить миграции `080`–`082` на изолированный staging PostgreSQL и выполнить `TEST_DATABASE_URL=... TEST_POSTGREST_URL=... TEST_ANON_KEY=... node server/src/scripts/verify-gap02c-call-ai-pg.mjs` с результатом `PASS`.
2. Провести живой браузерный E2E в Chrome на staging-стенде (сценарии раздела 3).
3. Получить письменное разрешение владельца на контрольную выборку звонков (RU, TJ, смешанная речь) и выполнить ручную сверку человеком, владеющим языком записи (числа, суммы, даты, имена, договорённости, отсутствие вымышленных выводов и корректность `fragment_ref`).
