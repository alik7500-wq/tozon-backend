# M04.1 — Контракт Meta Lead Ads Webhook

- **Реализация:** [leadWebhook.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadWebhook.service.js), [leadAds.router.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadAds.router.js)
- **Изоляция:** полностью отделён от существующего Instagram Direct Webhook.

## 1. Endpoints

| Метод и URL | Назначение | Безопасность |
|---|---|---|
| `GET /api/marketing/webhooks/meta-leadgen` | Верификация Webhook (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`) | Feature flag `MARKETING_LEAD_ADS_WEBHOOK_ENABLED`, `crypto.timingSafeEqual` по `META_LEAD_ADS_VERIFY_TOKEN` (`403` при несовпадении, `503` если выключен) |
| `POST /api/marketing/webhooks/meta-leadgen` | Приём событий `leadgen` | Raw body limit `256 KB` (`413`), обязательный `X-Hub-Signature-256` (`HMAC-SHA256(rawBody, META_LEAD_ADS_APP_SECRET)` через `timingSafeEqual`; `401` при отсутствии, `403` при невалидной подписи) |
| `GET /api/marketing/lead-ads/dlq` | Просмотр `DEAD_LETTER` и `QUARANTINED` событий | RBAC `marketing.leads.view` + fail-closed `allowed_project_ids` |
| `POST /api/marketing/lead-ads/dlq/:id/replay` | Ручной безопасный replay события | RBAC `marketing.leads.manage` |

## 2. Правила маршрутизации и гарантии

- **Недоверие внешнему `project_id`:** любое поле `project_id`, переданное во входящем JSON, игнорируется (`external_project_id_ignored: true`). `project_id` определяется строго по активной записи в `mkt_lead_channel_bindings` (`page_id + form_id` → fallback `page_id + NULL`).
- **Карантин:** события с неизвестной страницей, неактивной привязкой или неоднозначной маршрутизацией сохраняются в `mkt_lead_ingest_queue` со статусом `QUARANTINED` (не теряются и не попадают в чужой ЖК).
- **Надёжный ACK:** ответ `200 OK` возвращается только после успешного сохранения в БД; при сбое БД возвращается `503` (`WEBHOOK_PERSISTENCE_FAILED`), чтобы Meta выполнила повторную доставку.
- **Техническая дедупликация:** `INSERT ... ON CONFLICT (external_source, external_lead_id) DO NOTHING` гарантирует идемпотентность при повторной и параллельной доставке.
