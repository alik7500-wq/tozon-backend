# M04.1 — Отчёт по Mock Meta Lead Ads Provider

- **Интерфейс:** [leadAdsProvider.interface.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAdsProvider.interface.js)
- **Реализация:** [mockMetaLeadAds.provider.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/mockMetaLeadAds.provider.js)

## 1. Поддерживаемые операции контракта

- `getLeadById({ leadgenId, pageId })` — синтетические заявки Facebook (`platform: 'fb'`) и Instagram (`platform: 'ig'`) для пилота `TOZON PLAZA` и мультипроектного `TOZON TOWER`.
- `getAdMetadata({ adId })` — fallback-обогащение `campaign_id` / `adset_id` (имитирует будущий `GET /{ad_id}` через `ads_read` без требования `ads_management`).
- `listFormLeads({ formId, sinceIso })` — синтетический Recovery Sync заявок формы.

## 2. Имитация сбоев (Fault Injection, 100% проверено тестами)

- `AUTH_ERROR` → HTTP `401`, `retryable: false`, `metaCode: 190` → немедленно в `DEAD_LETTER`.
- `RATE_LIMIT` → HTTP `429`, `retryable: true`, `retryAfterSeconds` → `RETRY_PENDING` с backoff.
- `TIMEOUT` → HTTP `504`, `retryable: true` → повторы до `max_attempts`, затем `DEAD_LETTER`.
- `API_UNAVAILABLE` → HTTP `503`, `retryable: true`.
- `MISSING_AD_METADATA` → обнуление `adId`/`adsetId`/`campaignId` для проверки корректной деградации.

Реальные запросы к Meta Graph API в M04.1 **не выполняются** (`isMock() === true`).
