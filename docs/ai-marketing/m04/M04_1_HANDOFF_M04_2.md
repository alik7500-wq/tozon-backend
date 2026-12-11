# M04.1 — Handoff to M04.2 (Live Meta Lead Ads Read-Only Integration)

- **Статус:** `M04_1_FOUNDATION_READY`, `M04_2_LIVE_META_PENDING`, `AI_LIVE_BLOCKED`, `PRODUCTION_BLOCKED`
- **Шаблон локальной конфигурации без секретов:** [lead-ads.env.example](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/lead-ads.env.example)

## 1. Готовый фундамент для M04.2

- **Схема БД (черновики в PGlite):** `085`–`088` + симметричные rollback-скрипты.
- **Webhook & Queue & DLQ:** полностью готовы и проверены на 26 сценариях; `LiveMetaLeadAdsProvider` реализует интерфейс `LeadAdsProvider` (`getLeadById`, `getAdMetadata`, `listFormLeads`) без изменения Webhook и Worker.
- **CRM Reuse Adapters:** `crmReuse.adapters.js` готов к подключению на M04.3 (`crm_intake_lead`, `ContactsService`, `RoundRobinService`, `leadSla.service.js`, `user_project_access`).
- **Feature Flags (все выключены по умолчанию):** `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`.

## 2. Необходимые действия владельца перед стартом M04.2

1. Предоставить **Facebook Page ID** страницы **TOZON PLAZA** (`project_id = 3`).
2. Назначить страницу **TOZON PLAZA** системному пользователю `TozonMarketing` (`61597344994611`) и добавить приложение `TOZON AI Marketing` (`1693612795557994`) в **Leads Access Manager → CRMs**.
3. Подготовить Never-Expiring **System User Page Access Token** с минимальными разрешениями (`ads_read`, `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads` — **без `ads_management`**) и согласовать локальное сохранение `META_LEAD_ADS_APP_SECRET` и `META_LEAD_ADS_VERIFY_TOKEN` в `.env.marketing.local` (секреты в чат не передавать).
4. Подробная пошаговая инструкция с URL приведена в [M04_0_OWNER_ACTIONS.md](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/M04_0_OWNER_ACTIONS.md).

## 3. Оставшиеся ограничения

- Реальные CRM-лиды не создаются до M04.3.
- Миграции `085`–`088` не применяются к Production БД без отдельного release gate.
- `MARKETING_AI_LIVE_ENABLED=false`, `POPUTKI.ONLINE` исключён, Instagram Direct не затрагивается.
