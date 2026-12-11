# M04.0 — Требования Meta Lead Ads API и Webhooks

- **Базовое приложение:** `TOZON AI Marketing` (App ID: `1693612795557994`, Business Portfolio: `Tozon_Plaza`, Business ID: `1837125720756139`)
- **Пилотный рекламный аккаунт:** `TOZON PLAZA — Ads` (`act_1487124836940471`)
- **Принцип минимальных привилегий:** текущий `ads_read` сохраняется; **`ads_management` НЕ запрашивается** на этапе M04 без отдельного обоснования и разрешения владельца.

---

## 1. Механизм получения рекламных заявок (Instant Forms — Facebook & Instagram)

1. Пользователь заполняет Instant Form в Facebook или Instagram Lead Ads.
2. Meta отправляет HTTP `POST` на наш Webhook (`field: "leadgen"`). **Важно:** Webhook НЕ содержит персональные данные (`field_data`), а только метаданные (`leadgen_id`, `form_id`, `page_id`, `ad_id`, `adgroup_id` [= `adset_id`], `created_time`).
3. Сервер обязан:
   - Проверить заголовок `X-Hub-Signature-256` (`sha256=<HMAC-SHA256(rawBody, META_APP_SECRET)>` через `crypto.timingSafeEqual`).
   - Ответить `200 OK` в течение `< 3 сек`, поставив событие в идемпотентную очередь `mkt_lead_ingest_queue` (защита от таймаутов и повторной доставки Meta).
4. Воркер делает `GET`-запрос к Graph API с **Page Access Token** (зашифрованным в БД через `AES-256-GCM`):
   ```http
   GET https://graph.facebook.com/v21.0/{leadgen_id}
     ?fields=id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data
   ```
   - Поле `platform` (`fb` / `ig`) позволяет точно разделить источники `FACEBOOK_LEAD_ADS` и `INSTAGRAM_LEAD_ADS`.
   - Если `campaign_id` / `adset_id` отсутствуют в ответе `leadgen_id` (бывает при ограниченных правах Page Token), выполняется fallback-обогащение через существующий Read-Only `MetaMarketingPlatformAdapter` (`ads_read`: `GET /{ad_id}?fields=id,name,adset_id,campaign_id`)! Это позволяет **НЕ запрашивать `ads_management`**!

---

## 2. Подписка приложения на события Facebook Page

- **Верификация Webhook (`GET`):** обработка `hub.mode=subscribe`, сверка `hub.verify_token` (constant-time), возврат `hub.challenge`.
- **Подписка страницы (`POST`):**
  ```http
  POST https://graph.facebook.com/v21.0/{page_id}/subscribed_apps
    ?subscribed_fields=leadgen
    &access_token={PAGE_ACCESS_TOKEN}
  ```
- **Хранение в CRM:** связь `(project_id, meta_page_id, meta_ad_account_id)` в таблице `mkt_lead_sources_config` позволяет поддерживать несколько страниц и ЖК (TOZON PLAZA, TOWER, GARDEN, RESIDENCE, ЖК Кристалл).

---

## 3. Необходимые разрешения, токены и Leads Access Manager

| Компонент | Требование | Обоснование |
|---|---|---|
| **Разрешения Meta (минимум для M04)** | `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads` *(+ действующий `ads_read`)* | Чтение `field_data`, подписка на `leadgen` webhook и чтение форм страницы. `ads_management` **НЕ требуется**, т.к. метаданные кампаний читаются через `ads_read` |
| **Тип токена для Lead Ads** | **Never-expiring System User Page Access Token** (полученный через System User `TozonMarketing` с назначенным активом Facebook Page) | Исключает обрыв синхронизации каждые 60 дней; шифруется через `social-token-crypto.js` (`AES-256-GCM`) |
| **Leads Access Manager** | Явное добавление приложения `TOZON AI Marketing` в **Business Settings → Integrations → Leads access → CRMs** для каждой Facebook Page | Критично: при настроенном Leads Access Manager Meta молча блокирует webhook и возвращает ошибку `CRM access has been revoked` |
| **App Review & Business Verification** | Для пилота на **собственных** страницах и аккаунтах Business Portfolio `Tozon_Plaza` (System User с ролью на Page + Ad Account) можно работать без публичного App Review в режиме внутреннего бизнес-использования; для масштабирования на внешние компании (M09 SaaS) потребуются **App Review** (`leads_retrieval`, `pages_manage_ads`) и **Business Verification** | Соответствует архитектуре M00.1 (пилот на собственных аккаунтах TOZON, SaaS-коммерциализация на M09) |
| **META_APP_SECRET** | Потребуется в M04.1 исключительно для проверки `X-Hub-Signature-256` (согласовать отдельно с владельцем, хранить только в `.env` / секретах сервера, никогда в Git/логах/Frontend) | Обязательное требование безопасности Meta Webhooks |

---

## 4. Восстановление пропущенных заявок и обработка ошибок

- **90-дневное окно Meta:** Meta хранит данные лидов для API-выгрузки ровно **90 дней**.
- **Механизм Recovery Sync (страховка от потерянных webhook):**
  - Периодический read-only опрос (раз в 15–30 минут или по кнопке ручной сверки):
    ```http
    GET https://graph.facebook.com/v21.0/{form_id}/leads
      ?filtering=[{"field":"time_created","operator":"GREATER_THAN","value":<unix_ts>}]
      &limit=100
    ```
  - Каждый полученный `leadgen_id` проходит через тот же идемпотентный ключ `UNIQUE (external_source, external_lead_id)` — дубли отбрасываются на Уровне 1.
- **Коды ошибок и ретраи:**
  - `429` / Meta codes `4`, `17`, `32`, `613` (Rate Limit) → exponential backoff (до 5 попыток), затем `DLQ`.
  - `190` (Expired/Invalid Token) или `200` / `CRM access revoked` → алерт администратору, статус интеграции `REAUTH_REQUIRED`, остановка ретраев до переподключения.
  - `100` (Invalid leadgen_id / старше 90 дней) → терминальная ошибка в `DLQ` без бесконечных ретраев.
