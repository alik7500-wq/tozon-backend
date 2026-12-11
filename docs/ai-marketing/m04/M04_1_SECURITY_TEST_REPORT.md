# M04.1 — Отчёт по тестам безопасности и регрессии (все 26 проверок §13)

- **Тестовый файл:** [m04_1_leadFoundation.test.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/__tests__/m04_1_leadFoundation.test.js)
- **Общий результат Backend:** `38/38` файлов, **`290/290` тестов PASS** (включая `287` существующих тестов M00–M03 и `Sandbox DB Guard` `4/4`).
- **Общий результат Frontend:** `src/features/marketing` `3/3` файла (**`7/7` PASS**), `vite build` **PASS**.

## Матрица всех 26 обязательных проверок (§13)

| # | Проверка | Статус |
|---|---|---|
| 1 | Миграции `085`–`088` на чистой изолированной БД (PGlite) | **PASS** |
| 2 | Повторное идемпотентное применение миграций | **PASS** |
| 3 | Симметричный rollback `088`→`085` без повреждения контрольных данных | **PASS** |
| 4 | RLS (`relrowsecurity=true`) + `REVOKE ALL FROM anon, authenticated` | **PASS** |
| 5 | Межпроектная изоляция + триггер `origin_project_id` + исключение `POPUTKI.ONLINE` | **PASS** |
| 6 | Корректная подпись Webhook (`X-Hub-Signature-256`, `timingSafeEqual`) | **PASS** |
| 7 | Некорректная подпись → `403 WEBHOOK_SIGNATURE_INVALID` | **PASS** |
| 8 | Отсутствующая подпись → `401 WEBHOOK_SIGNATURE_MISSING` | **PASS** |
| 9 | Корректный GET verification challenge | **PASS** |
| 10 | Некорректный GET verify token → `403` | **PASS** |
| 11 | Неизвестная страница → `QUARANTINED` (внешний `project_id` игнорируется) | **PASS** |
| 12 | Повторный `leadgen_id` → DB-уровень `ON CONFLICT DO NOTHING` | **PASS** |
| 13 | Параллельная доставка одинакового события (`Promise.all`) → строго 1 строка | **PASS** |
| 14 | Параллельная работа 2 воркеров (`FOR UPDATE SKIP LOCKED`) → без дублей | **PASS** |
| 15 | Повторная обработка `COMPLETED` задачи невозможна | **PASS** |
| 16 | Восстановление зависшей `PROCESSING` задачи (`recoverStuckJobs`) | **PASS** |
| 17 | Ошибка авторизации (`AUTH_ERROR`) → немедленно `DEAD_LETTER` | **PASS** |
| 18 | Rate limit (`RATE_LIMIT`) → `RETRY_PENDING` с backoff | **PASS** |
| 19 | Timeout (`TIMEOUT`) → исчерпание `max_attempts` → `DEAD_LETTER` | **PASS** |
| 20 | Dead Letter Queue (`listQueue({ statuses: ['DEAD_LETTER'] })`) | **PASS** |
| 21 | Безопасный ручной replay (`replayDeadLetter`) → `COMPLETED` | **PASS** |
| 22 | Маскирование PII (`+992 *** ** 01`, `s***@example.test`, `Т*** П***`) | **PASS** |
| 23 | Отсутствие секретов (`appSecret`, `verifyToken`, `EAA...`) в логах (`scrubSecretsAndPii`) | **PASS** |
| 24 | Запрет Live Meta при выключенных feature flags (`assertLiveLeadAdsAllowed`) | **PASS** |
| 25 | Отсутствие обращений к Production БД (`PGlite` + `Sandbox DB Guard` `4/4`) | **PASS** |
| 26 | Отсутствие передачи PII лидов в OpenAI + контракт бизнес-дедупликации + RBAC | **PASS** |
