# M04.1 — Lead Integration Foundation Report

- **Этап:** M04.1 (фундамент интеграции рекламных заявок в Marketing Sandbox; реальные лиды Meta и CRM-лиды не создавались)
- **Ветки:** `feat/ai-marketing` (`D:\tozon-crm-marketing\server`, `D:\tozon-crm-marketing\client`)
- **Feature Flags (по умолчанию ВСЕ выключены / `mock`):**
  - `MARKETING_LEAD_ADS_ENABLED=false`
  - `MARKETING_LEAD_ADS_PROVIDER=mock`
  - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false`
  - `MARKETING_LEAD_ADS_WORKER_ENABLED=false`
  - `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`
- **Статус AI / Production:** `MARKETING_AI_LIVE_ENABLED=false`, `AI_LIVE_BLOCKED`, `PRODUCTION_BLOCKED`.

---

## 1. Созданные и изменённые файлы

### Миграции (черновики, проверены в изолированном PGlite; НЕ применялись к Production)
- `src/db/migrations/085_mkt_lead_channel_bindings.sql` + `rollback_085_mkt_lead_channel_bindings.sql`
- `src/db/migrations/086_mkt_lead_ingest_queue.sql` + `rollback_086_mkt_lead_ingest_queue.sql`
- `src/db/migrations/087_mkt_lead_touchpoints.sql` + `rollback_087_mkt_lead_touchpoints.sql`
- `src/db/migrations/088_mkt_deal_attributions.sql` + `rollback_088_mkt_deal_attributions.sql`

### Модуль `src/modules/marketing/leadAds/`
- [leadAds.config.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAds.config.js) — feature flags, fail-closed `assertLiveLeadAdsAllowed()`, маскирование PII и секретов.
- [leadAdsProvider.interface.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAdsProvider.interface.js) — единый контракт провайдера (Mock → будущий Live).
- [mockMetaLeadAds.provider.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/mockMetaLeadAds.provider.js) — синтетический Mock-провайдер с имитацией ошибок (`AUTH_ERROR`, `RATE_LIMIT`, `TIMEOUT`, `API_UNAVAILABLE`, `MISSING_AD_METADATA`).
- [leadQueue.repository.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadQueue.repository.js) — PostgreSQL/PGlite репозиторий (`ON CONFLICT DO NOTHING`, `FOR UPDATE SKIP LOCKED`, stale lease recovery, DLQ, replay, append-only touchpoints).
- [leadWebhook.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadWebhook.service.js) — GET challenge, HMAC-SHA256 `timingSafeEqual`, мульти-события, маршрутизация по `mkt_lead_channel_bindings`, карантин неизвестных страниц.
- [leadQueueWorker.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadQueueWorker.service.js) — асинхронный воркер с exponential backoff, `Retry-After`, DLQ и безопасным ручным replay.
- [crmReuse.adapters.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/crmReuse.adapters.js) — адаптеры для переиспользования `crm_intake_lead`, `crm_intake_matches`, `ContactsService`, `RoundRobinService`, `leadSla.service.js`, `user_project_access` и контракт бизнес-дедупликации.
- [leadAds.router.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAds.router.js) — изолированный Express router (`GET/POST /webhooks/meta-leadgen`, `GET /lead-ads/dlq`, `POST /lead-ads/dlq/:id/replay`).
- [marketingAccess.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/rbac/marketingAccess.js) — права M04 (`marketing.leads.*`, `marketing.attribution.*`, `marketing.finance.view`) без авто-выдачи существующим пользователям.
- [m04_1_leadFoundation.test.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/__tests__/m04_1_leadFoundation.test.js) — 26 обязательных проверок M04.1 в PGlite.
- [lead-ads.env.example](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/lead-ads.env.example) — шаблон локальной конфигурации без секретов.

---

## 2. Итоги тестирования

- **Backend:** `38/38` файлов, **`290/290` тестов PASS** (`287` существующих M00–M03 + `3` комплексных сьюта M04.1, покрывающих все 26 проверок §13).
- **Frontend:** Marketing `3/3` файла (**`7/7` PASS**), `vite build` **PASS**.
- **Изоляция:** `0` обращений к Production БД, `0` изменений в Instagram Direct, `reports/marketingAttribution.service.js` и POPUTKI.ONLINE.
