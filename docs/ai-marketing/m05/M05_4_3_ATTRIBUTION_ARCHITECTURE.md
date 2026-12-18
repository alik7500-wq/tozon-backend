# M05.4.3 — Marketing Attribution Architecture (R03)

- **Статус:** `M05.4.3 SANDBOX_READY / PRODUCTION_BLOCKED`
- **Программная реализация:** `ATTRIBUTION_SUBSOURCES` и `resolveMarketingAttributionSubsource` в `src/modules/marketing/analytics/financialRemediationModels.service.js`.

---

## 1. Принцип обратной совместимости с CRM

- Действующее поле `deals.sales_source` (`DIRECT`, `MARKETER`, и др.) **НЕ удаляется и НЕ перезаписывается**.
- Все правила расчёта комиссий внешних маркетологов и менеджеров продаж, опирающиеся на `deals.sales_source`, сохраняются без изменений (`commissionRuleImpact: 'NONE_LEGACY_SALES_SOURCE_PRESERVED'`).

## 2. 10 стандартизованных подисточников (`ATTRIBUTION_SUBSOURCES`)

| Код | Назначение | Условие присвоения |
|---|---|---|
| `DIRECT` | Прямое обращение (офис, звонок) | Явно указан или legacy `DIRECT` / `WALK_IN` / `PHONE` |
| `PAID_META` | Платная реклама Facebook / Instagram Lead Ads | **ТОЛЬКО** при подтверждённой связке `(campaignId || adId || leadId)` |
| `ORGANIC_INSTAGRAM` | Органический Instagram (директ, посты) | Явно подтверждён оператором/лидом |
| `ORGANIC_FACEBOOK` | Органический Facebook | Явно подтверждён |
| `WHATSAPP` | Входящее обращение WhatsApp | Явно указан или legacy `WHATSAPP` |
| `TELEGRAM` | Входящее обращение Telegram | Явно указан или legacy `TELEGRAM` |
| `REFERRAL` | Рекомендация / агент | Явно указан или legacy `REFERRAL` |
| `EXTERNAL_MARKETER` | Внешний маркетолог / партнёр | Legacy `MARKETER` без доказанной связки с Meta Ads |
| `OTHER` | Прочий подтверждённый канал | Явно указан или legacy `OTHER` |
| `UNKNOWN` | Источник не подтверждён | Значение по умолчанию, а также при попытке присвоить `PAID_META` без доказательной связки |

## 3. Защита от искажения ROAS и CAC

1. **Запрет ретроспективной приписки:** ни одна историческая сделка со значением `deals.sales_source = 'MARKETER'` не может быть отнесена к `PAID_META` без проверяемой связки `(campaign_id, adset_id, ad_id, lead_id, deal_id)`. По умолчанию такие сделки классифицируются как `EXTERNAL_MARKETER` (`paidMetaVerified = false`).
2. **Контракт сквозной связки:** для будущих сделок из Meta Lead Ads сохраняется цепочка `campaign_id → adset_id → ad_id → lead_id → deal_id`, обеспечивающая расчёт достоверного `CPL`, `CAC` и `Cash ROAS` исключительно по подтверждённым рекламным продажам.
