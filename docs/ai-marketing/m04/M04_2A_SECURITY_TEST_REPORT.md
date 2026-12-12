# M04.2A — Отчёт по тестированию безопасности и регрессии (все 27 проверок §16)

- **Тестовый файл:** [m04_2a_liveAdapterAndRecovery.test.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/__tests__/m04_2a_liveAdapterAndRecovery.test.js) (локальный Mock HTTP Server + изолированный PGlite)
- **Backend регрессия:** `39/39` файлов, **`293/293` тестов PASS** (все `290` предыдущих + `3` новых комплексных сьюта M04.2A; `Sandbox DB Guard` `4/4`).
- **Frontend:** Marketing `3/3` файла (**`7/7` PASS**), `vite build` **PASS**.

## Матрица всех 27 обязательных проверок (§16)

| # | Проверка | Статус |
|---|---|---|
| 1 | Корректное получение заявки (`GET /{leadgen_id}` через Mock HTTP Server) | **PASS** |
| 2 | Неполные данные заявки (`platform: UNKNOWN`, `isOrganic: null`, не гадает по названию кампании) | **PASS** |
| 3 | Нормализация RU/TG полей (`ному_насаб`, `рақами_телефон`, `забон`, `шумораи_ҳуҷра`, `пешпардохт`, `муҳлат`) | **PASS** |
| 4 | Нормализация телефонов (TJ, `+7`, `00998`, неоднозначный иностранный → `AMBIGUOUS_FOREIGN` без `+992`) | **PASS** |
| 5 | Неизвестные поля формы сохраняются в `extraAnswers` без потери заявки | **PASS** |
| 6 | Отсутствующие обязательные поля → `status: NEEDS_REVIEW` | **PASS** |
| 7 | Получение рекламных метаданных (`GET /{ad_id}` через `ads_read`) | **PASS** |
| 8 | Недоступность рекламных метаданных → мягкая деградация `METADATA_UNAVAILABLE` | **PASS** |
| 9 | Pagination (`getFormLeads` по курсору `after` на 2 страницах) | **PASS** |
| 10 | Recovery checkpoint (`getCheckpoint(3, 'form_plaza_001')`) | **PASS** |
| 11 | Повторная синхронизация (`newEnqueued: 0`, `duplicates: 3`) | **PASS** |
| 12 | Техническая дедупликация на уровне БД (`ON CONFLICT DO NOTHING`) | **PASS** |
| 13 | Неоднозначное совпадение клиента (`HOLD_AMBIGUOUS_CONTACT`, 0 реальных CRM-лидов) | **PASS** |
| 14 | Межпроектная изоляция (`project_id=4` видит 0 событий `project_id=3`) | **PASS** |
| 15 | Неизвестная форма / страница отклонена (`422 RECOVERY_BINDING_NOT_FOUND`) | **PASS** |
| 16 | Недействительный / истёкший токен (`INVALID_TOKEN`, `TOKEN_EXPIRED`, `retryable: false`) | **PASS** |
| 17 | Недостаточные разрешения (`LEADS_ACCESS_DENIED`, `PAGE_ACCESS_DENIED`, `PERMISSION_DENIED`) | **PASS** |
| 18 | Rate limit (`429` / code `17` → `RATE_LIMIT`, `retryable: true`, `retryAfterSeconds: 45`) | **PASS** |
| 19 | Timeout (`NETWORK_TIMEOUT`, `retryable: true`) | **PASS** |
| 20 | Недоступность Meta (`503` → `PROVIDER_UNAVAILABLE`, `retryable: true`) | **PASS** |
| 21 | Безопасное восстановление очереди (`recoverStuckJobs`) | **PASS** |
| 22 | Защита от устаревшего worker (fencing token: `worker-A` `attempt=1` получает `null`) | **PASS** |
| 23 | Отсутствие секретов в URL/логах и маскирование PII (`scrubSecretsAndPii`) | **PASS** |
| 24 | Запрет Live API при выключенных флагах (`MARKETING_LEAD_ADS_LIVE_DISABLED`) | **PASS** |
| 25 | Отсутствие операций записи в Meta (100% HTTP-запросов = `GET`) | **PASS** |
| 26 | Отсутствие обращений к Production БД (`PGlite` + `Sandbox DB Guard` `4/4`) | **PASS** |
| 27 | Отсутствие передачи PII в OpenAI (модуль `leadAds` не импортирует и не вызывает OpenAI) | **PASS** |
