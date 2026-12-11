# M04.1 — Отчёт о миграциях 085–088 и Rollback (PGlite)

- **Проверка конфликтов:** номера `085`–`088` свободны (последняя существующая черновая миграция — `084_marketing_ai_usage_ledger.sql`). Существующие миграции не изменялись.
- **Среда проверки:** исключительно изолированный in-memory **PGlite**; к Production Supabase не применялись.

## 1. Схема таблиц и ограничения целостности

1. **`085_mkt_lead_channel_bindings.sql`** (`mkt_lead_channel_bindings`):
   - Мультипроектность (`project_id`, `channel_type`, `meta_page_id`, `meta_ad_account_id`, `meta_form_id`, `auth_config_ref`, `encrypted_page_token`, `sla_first_contact_minutes`, `is_active`).
   - Запрет неоднозначной маршрутизации: частичные `UNIQUE`-индексы `uq_mkt_lcb_active_page_form` и `uq_mkt_lcb_active_page_default`.
   - Исключение POPUTKI.ONLINE: `CONSTRAINT chk_mkt_lcb_no_poputki`.
2. **`086_mkt_lead_ingest_queue.sql`** (`mkt_lead_ingest_queue`):
   - Статусы: `RECEIVED`, `PROCESSING`, `RETRY_PENDING`, `COMPLETED`, `DEAD_LETTER`, `QUARANTINED`.
   - Техническая дедупликация на уровне БД: `CONSTRAINT uq_mkt_liq_source_external_id UNIQUE (external_source, external_lead_id)`.
   - Атомарные lease-блокировки: `locked_by`, `locked_at`, `lease_expires_at`, частичные индексы `idx_mkt_liq_claimable` и `idx_mkt_liq_stale_lease`.
3. **`087_mkt_lead_touchpoints.sql`** (`mkt_lead_touchpoints`):
   - Append-only история касаний (все 12 канонических источников, `campaign_id`, `adset_id`, `ad_id`, `form_id`, `leadgen_id`, `utm_*`, `is_first_touch`).
   - Триггер `trg_mkt_lead_touchpoints_immutable` запрещает `DELETE` и `UPDATE` первичных атрибуционных колонок.
4. **`088_mkt_deal_attributions.sql`** (`mkt_deal_attributions`):
   - Модели `FIRST_TOUCH` и `LAST_PAID_TOUCH`, `model_version`, `attribution_window_days`, `touchpoint_id REFERENCES mkt_lead_touchpoints(id) ON DELETE RESTRICT`.
   - Защита от двойного учёта: `CONSTRAINT uq_mkt_da_deal_model UNIQUE (deal_id, attribution_model)`.
   - Триггер `trg_mkt_deal_attributions_check_origin` проверяет `origin_project_id === touchpoint.project_id` (защита от межпроектной подмены).

## 2. Безопасность БД и результаты проверок в PGlite

- На всех 4 таблицах включён `ENABLE ROW LEVEL SECURITY` (`relrowsecurity = true`) и выполнен `REVOKE ALL FROM anon, authenticated` (`has_table_privilege = false`).
- Повторное применение всех 4 миграций (`IF NOT EXISTS` / `CREATE OR REPLACE`) — **PASS**.
- Симметричный rollback (`rollback_088` → `rollback_085`) проверен с контрольной таблицей `unrelated_crm_sentinel` — **PASS** (существующие данные не повреждены).
