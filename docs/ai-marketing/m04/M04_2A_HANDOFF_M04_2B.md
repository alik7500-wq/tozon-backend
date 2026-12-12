# M04.2A — Handoff to M04.2B (Live Meta Lead Ads Sandbox Verification)

- **Статус:** `M04_2A_IMPLEMENTATION_READY`, `M04_2B_LIVE_ACCEPTANCE_PENDING`, `AI_LIVE_BLOCKED`, `PRODUCTION_BLOCKED`
- **Все флаги по умолчанию выключены:** `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.

## 1. Что готово к M04.2B

- `LiveMetaLeadAdsProvider` (строго GET-only, все 11 кодов ошибок Meta, отдельная авторизация Page Token + опциональный read-only `ads_read` fallback).
- `LeadNormalizer` + `FormMappingRegistry` (RU/TG, умная нормализация телефонов без ошибочного `+992`, `NEEDS_REVIEW`, запрет профилирования).
- `LeadRecoverySyncService` (пагинация, checkpoint, in-flight lock, `mkt_lead_channel_bindings`, без авто-cron).
- `LeadQueueRepository` с fencing token (`locked_by` + `attempts`) против устаревших воркеров.
- `createSandboxCrmIntakeAdapter` для безопасной проверки бизнес-дедупликации без создания реальных CRM-лидов.

## 2. Предусловия старта M04.2B

1. Выполнение владельцем шагов из [M04_2B_OWNER_SETUP_GUIDE.md](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/M04_2B_OWNER_SETUP_GUIDE.md) (Facebook Page ID TOZON PLAZA, Leads Access Manager, System User Page Token без `ads_management`, локальные `META_LEAD_ADS_APP_SECRET` и `META_LEAD_ADS_VERIFY_TOKEN`).
2. Отдельное письменное разрешение владельца на живую проверку в Sandbox с синтетической заявкой из Meta Lead Ads Testing Tool.
