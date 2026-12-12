# M04.1 — Meta Lead Ads Webhook Integration Report

- **Дата:** 2026-12-13 (Asia/Dushanbe)
- **Рабочая среда:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, `D:\tozon-crm-marketing\client`, ветки `feat/ai-marketing`)
- **Данные Meta:**
  - Приложение: **TOZON AI Marketing** (`App ID: 1693612795557994`)
  - Business Portfolio ID: `1837125720756139`
  - Ad Account ID: `act_1487124836940471`
  - Webhook Object: `Page` | Field: `leadgen`
  - Совместимость с **API `v27.0`** (отображаемой в интерфейсе Meta): **ПОДТВЕРЖДЕНА** — `leadAds.config.js` и `LiveMetaLeadAdsProvider` поддерживают настраиваемую версию `META_API_VERSION` по формату `v\d+\.\d+` (включая `v23.0` и `v27.0`), проверено тестом `m04_1_webhookHttpIntegration.test.js` с `META_API_VERSION=v27.0`.
- **Ограничения соблюдены:** деплой не выполнялся, Production / `main` / действующая БД / Instagram Direct / POPUTKI.ONLINE не затрагивались, секреты и Verify Token в отчёте и Git не раскрываются, `MARKETING_AI_LIVE_ENABLED=false`.

---

## 1. Реализованные функции (§3)

1. **Отдельный изолированный Webhook endpoint:**
   - Путь: **`/api/marketing/webhooks/meta-leadgen`** (полностью отделён от Production Instagram Direct `/api/integrations/instagram/webhook`).
   - `GET /api/marketing/webhooks/meta-leadgen` — проверка `hub.mode=subscribe`, `crypto.timingSafeEqual` по `META_LEAD_ADS_VERIFY_TOKEN`, возврат `hub.challenge` (`200 text/plain` / `403` при ошибке).
   - `POST /api/marketing/webhooks/meta-leadgen` — захват исходного `rawBody` (`express.raw`, лимит `256 KB`) до глобального JSON-парсера, обязательная проверка `X-Hub-Signature-256` (`HMAC-SHA256` + `timingSafeEqual` по `META_LEAD_ADS_APP_SECRET`; `401` при отсутствии, `403` при несовпадении).
2. **Получение данных заявки и метаданных Meta Graph API:**
   - [liveMetaLeadAds.provider.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/liveMetaLeadAds.provider.js) (`GET /{leadgen_id}`, `GET /{ad_id}` через `ads_read`, `GET /{form_id}`, `GET /{form_id}/leads`, `validateConnection`, 11 кодов ошибок Meta) + [mockMetaLeadAds.provider.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/mockMetaLeadAds.provider.js).
3. **Защита от дублирования, маршрутизация ЖК и сохранение метаданных:**
   - Атомарная дедупликация по `UNIQUE (external_source, external_lead_id)` (`leadgen_id`) в `mkt_lead_ingest_queue` и неизменяемой `mkt_lead_touchpoints` (`page_id`, `form_id`, `ad_id`, `adset_id`, `campaign_id`, `project_id`).
   - Привязка к ЖК (`project_id`) строго через `mkt_lead_channel_bindings` (внешний `project_id` игнорируется; неизвестные страницы → `QUARANTINED`). Адаптеры привязки к менеджеру и CRM (`crmReuse.adapters.js` → `RoundRobinService`, `ContactsService`, `leadSla.service.js`).
4. **Очередь, ретраи, DLQ, RBAC и защита ПДн:**
   - `FOR UPDATE SKIP LOCKED`, fencing token (`locked_by + attempts`), exponential backoff + `Retry-After`, `DEAD_LETTER`, безопасный `replayDeadLetter`, маскирование PII (`scrubSecretsAndPii`), fail-closed RBAC (`marketing.leads.view` / `marketing.leads.manage`), `0` передачи ПДн в OpenAI.
5. **Изолированный Sandbox Webhook Server и конфигурация Render:**
   - [webhookSandboxServer.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/webhookSandboxServer.js) — автономный сервер на изолированном in-memory PGlite (`GET /health` + `/api/marketing/webhooks/meta-leadgen`), не требующий доступа к Production Supabase.
   - [render.marketing-sandbox.yaml](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/render.marketing-sandbox.yaml) — конфигурация отдельного тестового сервиса `tozon-marketing-webhook-sandbox` (`autoDeploy: false`, все секреты `sync: false`).
   - Криптографически стойкий 256-битный `META_LEAD_ADS_VERIFY_TOKEN` сгенерирован и сохранён исключительно в gitignored `.env.marketing.local` (значение не логируется).

---

## 2. Результаты тестирования

- **HTTP Integration (`m04_1_webhookHttpIntegration.test.js`):** **`2/2` PASS** (`GET /health` с `v27.0`, `GET` challenge `200`/`403`, `POST` HMAC `200`/`401`/`403`, дедупликация `leadgen_id`, обработка воркером с сохранением `campaign_id`/`adset_id`/`ad_id`, RBAC `403` для неавторизованного DLQ).
- **Marketing + Sandbox DB Guard регрессия:** **все тесты PASS** (включая `m04_1_leadFoundation.test.js` 26 проверок, `m04_2a_liveAdapterAndRecovery.test.js` 27 проверок, `m03_4_sandboxDbGuard.test.js` `4/4`, `0` обращений к Production БД).
- **Frontend:** Marketing `3/3` файла (**`7/7` PASS**), `vite build` **PASS**.

---

## 3. Необходимые переменные окружения (Render Test Service)

| Переменная | Назначение | Значение / Хранение |
|---|---|---|
| `MARKETING_LEAD_ADS_ENABLED` | Главный флаг модуля Lead Ads | `false` (включить `true` только на время теста) |
| `MARKETING_LEAD_ADS_PROVIDER` | Режим провайдера | `mock` (или `live` после разрешения) |
| `MARKETING_LEAD_ADS_WEBHOOK_ENABLED` | Включение Webhook endpoint | `false` → `true` на время верификации |
| `MARKETING_LEAD_ADS_WORKER_ENABLED` | Включение воркера очереди | `false` → `true` на время теста |
| `META_API_VERSION` | Версия Meta Graph API | `v27.0` (или `v23.0`) |
| `META_APP_ID` / `META_BUSINESS_PORTFOLIO_ID` / `META_AD_ACCOUNT_ID` | Метаданные TOZON PLAZA | `1693612795557994` / `1837125720756139` / `act_1487124836940471` |
| `META_LEAD_ADS_PILOT_PROJECT_ID` | ID пилотного ЖК | `3` (TOZON PLAZA) |
| `META_LEAD_ADS_PAGE_ID` | Facebook Page ID TOZON PLAZA | Секрет / Env (`sync: false`) |
| `META_LEAD_ADS_VERIFY_TOKEN` | 256-битный Verify Token | Секрет / Env (`sync: false`; сгенерирован в `.env.marketing.local`) |
| `META_LEAD_ADS_APP_SECRET` | App Secret для `X-Hub-Signature-256` | Секрет / Env (`sync: false`) |
| `META_LEAD_ADS_PAGE_TOKEN` | System User Page Access Token | Секрет / Env (`sync: false`) |

---

## 4. Необходимые разрешения Meta и путь Webhook endpoint

- **Разрешения:** `leads_retrieval` *(Готово к тестированию)*, `pages_manage_metadata` *(Готово к тестированию)*, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`, + действующий `ads_read` (**`ads_management` не запрашивается**).
- **Предлагаемый публичный HTTPS Callback URL (после одобрения деплоя тестового сервиса Render):**
  `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen`

---

## 5. План развёртывания тестового сервиса и действия владельца

1. **После разрешения владельца:** создать отдельный Web Service `tozon-marketing-webhook-sandbox` на Render из ветки `feat/ai-marketing` по шаблону `render.marketing-sandbox.yaml` (без доступа к Production БД).
2. **Владелец задаёт секреты в Render Environment:** `META_LEAD_ADS_PAGE_ID`, `META_LEAD_ADS_VERIFY_TOKEN`, `META_LEAD_ADS_APP_SECRET`, `META_LEAD_ADS_PAGE_TOKEN` и включает `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`.
3. **Владелец в Meta for Developers (`1693612795557994 → Webhooks → Page`):** указывает Callback URL и Verify Token, нажимает **Verify and Save**, подписывает поле **`leadgen`**.
4. **Проверка:** отправка 1 синтетической заявки через **Meta Lead Ads Testing Tool** (`Preview Form`), проверка получения, HMAC, дедупликации и очистки; после проверки выключить Live-флаги / остановить тестовый сервис.

---

## 6. Итоговые статусы (§5)

- `WEBHOOK_IMPLEMENTATION_READY`
- `WEBHOOK_SECURITY_VERIFIED`
- `LEAD_DEDUPLICATION_VERIFIED`
- `SANDBOX_DEPLOYMENT_READY`
- `META_CONFIGURATION_PENDING`
- `PRODUCTION_BLOCKED`
