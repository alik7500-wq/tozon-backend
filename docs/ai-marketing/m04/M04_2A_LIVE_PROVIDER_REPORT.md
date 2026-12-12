# M04.2A — Live Meta Lead Ads Read-Only Provider Report

- **Реализация:** [liveMetaLeadAds.provider.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/liveMetaLeadAds.provider.js)
- **Общий контракт с Mock:** [leadAdsProvider.interface.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAdsProvider.interface.js) (`getLeadById`, `getAdMetadata`, `getFormMetadata`, `getFormLeads` / `listFormLeads`, `validateConnection`).
- **Операции записи в Meta:** отсутствуют (строго `method: 'GET'`; проверено на Mock HTTP Server — 100% запросов `GET`).
- **Версия Graph API:** настраиваемая (`META_API_VERSION`, по умолчанию `v21.0`).

## 1. Разделение токенов и разрешений (§6, §12)

| Операция | Токен | Необходимые разрешения |
|---|---|---|
| Чтение лидов (`GET /{leadgen_id}`, `GET /{form_id}/leads`) | Отдельный System User Page Access Token (`Authorization: Bearer`, не в URL) | `leads_retrieval` (+ доступ в Leads Access Manager) |
| Чтение форм и валидация страницы (`GET /{form_id}`, `GET /{page_id}`) | Page Access Token | `pages_show_list`, `pages_read_engagement`, `pages_manage_ads` |
| Подписка Webhook (`POST /{page_id}/subscribed_apps` — только при ручной настройке в M04.2B) | Page Access Token | `pages_manage_metadata` |
| Обогащение рекламных метаданных (`GET /{ad_id}`) | Существующий read-only `ads_read` токен (без изменений!) | `ads_read` (**`ads_management` НЕ запрашивается**) |

## 2. Достоверность метаданных и 11 кодов ошибок (§5, §11)

- Отсутствующие поля Meta не додумываются: `platform` → `'UNKNOWN'` (никогда не определяется по названию кампании), `isOrganic` → `null`, `campaignId`/`adsetId`/`adId` → `null`.
- При недоступности рекламных метаданных `getAdMetadata()` возвращает мягкую деградацию `{ available: false, errorCode: 'METADATA_UNAVAILABLE' }`, не теряя заявку.
- Классифицированы все 11 кодов ошибок:
  - **Постоянные (`retryable: false` → `DEAD_LETTER`):** `INVALID_TOKEN` (`190`), `TOKEN_EXPIRED` (`190/463,467`), `LEADS_ACCESS_DENIED`, `PAGE_ACCESS_DENIED` (`283`), `PERMISSION_DENIED` (`10/200/294`), `LEAD_NOT_FOUND` (`100/803/404`), `INVALID_RESPONSE`.
  - **Временные (`retryable: true` → `RETRY_PENDING` с backoff):** `RATE_LIMIT` (`429`/`4,17,32,613` + `Retry-After`), `NETWORK_TIMEOUT`, `PROVIDER_UNAVAILABLE` (`5xx`).
  - **Мягкие:** `METADATA_UNAVAILABLE`.
