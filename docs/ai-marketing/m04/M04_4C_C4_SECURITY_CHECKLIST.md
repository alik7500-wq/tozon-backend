# M04.4C-C4 — Чек-лист безопасности и негативных тестов (Security Checklist)

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Статус:** **READY** (все 8 негативных сценариев и Sandbox DB Guard подтверждены автотестами)

---

## 1. Чек-лист изоляции и защиты данных

| № | Требование безопасности | Проверка | Статус |
|---|---|---|---|
| 1 | Идентификатор Sandbox БД | `sxhbruwgjaeoritzpmkh` (`aws-1-eu-central-1.pooler.supabase.com:6543`) | **PASS** |
| 2 | Запрет подключения к Production БД `yeslzrrcwgcqfxhgbrqk` | `postgresSandboxClient.js` fail-closed guard + `m03_4_sandboxDbGuard.test.js` (4/4 PASS) | **PASS** |
| 3 | Проверка подписи Webhook (`X-Hub-Signature-256`) | `verifyMetaSignature256` (HMAC-SHA256 + `crypto.timingSafeEqual`, raw body) | **PASS** |
| 4 | Ограничение по разрешённым Page ID и Form ID | `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413` + `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122` + `mkt_lead_channel_bindings` | **PASS** |
| 5 | Отсутствие секретов в логах, `/health` и БД | `scrubSecretsAndPii`, `/health` возвращает только `hasPageToken: boolean` | **PASS** |
| 6 | Отключение внешних уведомлений (SMS / WhatsApp / Telegram) | `SandboxCrmIntakeService` не подключён к шлюзам уведомлений | **PASS** |
| 7 | Исключение тестовых лидов из коммерческой аналитики | Изолированные таблицы `mkt_sandbox_*` в отдельной БД `sxhbruwgjaeoritzpmkh` | **PASS** |
| 8 | RLS + FORCE RLS + REVOKE PUBLIC на всех таблицах Sandbox | Подтверждено на всех 10 таблицах `mkt_*` (M04.4B) | **PASS** |
| 9 | Live Worker выключен до разрешения владельца | `workerEnabled: false`, `isMock: true` на Render | **PASS** |
| 10 | Отсутствие влияния на Instagram Direct, `POPUTKI.ONLINE`, `main`, рекламу | Полная изоляция веток, сервисов и БД | **PASS** |

---

## 2. Матрица 8 обязательных негативных тестов (изолированная среда)

| № | Негативный сценарий | Подтверждающий автотест | Ожидаемый и фактический результат |
|---|---|---|---|
| 1 | Недействительная / отсутствующая подпись `X-Hub-Signature-256` | `m04_1_leadFoundation.test.js` + `m04_1_webhookHttpIntegration.test.js` | `HTTP 401` / `403`, запись не создаётся |
| 2 | Неизвестный `Page ID` | `m04_4c_livePreflightAndE2ePrep.test.js #5` | `QUARANTINED`, `ALLOWLIST_PAGE_DENIED:<pageId>`, `project_id=null` |
| 3 | Неизвестный `Form ID` | `m04_4c_livePreflightAndE2ePrep.test.js #5` | `QUARANTINED`, `ALLOWLIST_FORM_DENIED:<formId>`, `project_id=null` |
| 4 | Повторный `leadgen_id` | `m04_3_persistentStorageAndRecovery.test.js` | `LEAD_EVENT_DUPLICATE`, `duplicates=1`, ровно 1 запись в БД |
| 5 | Временная ошибка Meta API (`429`/`5xx`/timeout) | `m04_4b_full18Scenarios.test.js` + `m04_2a_liveAdapterAndRecovery.test.js` | `RETRY_SCHEDULED` → backoff → `DLQ` после `maxAttempts`, без потери события |
| 6 | Отсутствие обязательных данных (dummy phone из Testing Tool) | `m04_4c_livePreflightAndE2ePrep.test.js #6` | `COMPLETED` + `intakeStatus='NEEDS_REVIEW'` (без сбоя 500) |
| 7 | Недоступность Sandbox БД | `m04_4c_livePreflightAndE2ePrep.test.js #6` + `webhookSandboxServer.js` | `HTTP 503` `WEBHOOK_PERSISTENCE_FAILED` (fail-closed, без ложного ACK 200) |
| 8 | Попытка подключения к Production БД (`yeslzrrcwgcqfxhgbrqk`) | `m03_4_sandboxDbGuard.test.js` (4/4 PASS) | Немедленная блокировка до открытия соединения |
