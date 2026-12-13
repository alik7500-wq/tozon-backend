# M04.4 — Implementation Plan: Lead Processing & Sandbox CRM Integration

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Target Environment:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`, Supabase Sandbox `sxhbruwgjaeoritzpmkh`, Render `tozon-marketing-webhook-sandbox`)  
**Prerequisite:** `M04_3_COMPLETE` & `M04_4_HANDOFF_READY` (verified)  
**Status:** **PROPOSED — Awaiting Owner Approval Before Coding**

---

## 1. Reuse Inventory (Already Implemented — DO NOT DUPLICATE)

| Capability | Existing Module / Migration | Status |
|---|---|---|
| Page & Form → ЖК Binding DB | `085_mkt_lead_channel_bindings.sql` + `LeadQueueRepository.resolveActiveBinding()` / `upsertChannelBinding()` | Ready |
| Durable Queue, Quarantine, DLQ, `UNIQUE(external_source, external_lead_id)` | `086_mkt_lead_ingest_queue.sql` + `LeadQueueRepository` | Ready & Cloud Verified |
| Append-Only Attribution Touchpoints | `087_mkt_lead_touchpoints.sql` + `LeadQueueRepository.recordTouchpoint()` | Ready |
| Processing Attempt Log & Persistent Recovery Checkpoints | `089_mkt_lead_persistent_recovery.sql` + `LeadQueueRepository` + `LeadRecoverySyncService` | Ready |
| Meta Graph API v27.0 Lead Fetcher (GET-only, 11 error codes) | `liveMetaLeadAds.provider.js` + `mockMetaLeadAds.provider.js` | Ready |
| Worker Claim (`FOR UPDATE SKIP LOCKED`), Fencing, Backoff, DLQ, Replay | `leadQueueWorker.service.js` | Ready (needs normalizer wiring) |
| Phone E.164 & RU/TG Form Normalizer | `leadNormalizer.service.js` + `formMapping.service.js` | Ready (needs worker wiring) |
| Level-2 Business Dedup Contract | `crmReuse.adapters.js` (`evaluateBusinessDeduplication`) | Ready |
| RBAC & Project Scoping | `marketingAccess.js` (`marketing.leads.view`, `marketing.leads.manage`) | Ready |
| Fail-Closed Sandbox Postgres Client | `postgresSandboxClient.js` | Ready & Cloud Verified |

---

## 2. Detailed M04.4 Technical Plan (12 Workstreams)

### 2.1 Привязка Facebook Page и рекламных форм к конкретному ЖК
- **Reuse:** `public.mkt_lead_channel_bindings` (`085`) and `LeadQueueRepository.upsertChannelBinding()`.
- **M04.4 Delta:**
  - Add authenticated Admin/Manager endpoints in `leadAds.router.js`:
    - `GET /api/marketing/lead-ads/bindings` (filtered by `getAllowedMarketingProjectIds(req.user)`)
    - `POST /api/marketing/lead-ads/bindings` (creates/updates Page or Page+Form → `project_id` binding; `marketing.leads.manage` + project scope check)
    - `PATCH /api/marketing/lead-ads/bindings/:id/status` (activate/deactivate binding)
  - Support re-routing previously `QUARANTINED` events once a Page/Form binding is added (via existing `POST /api/marketing/lead-ads/dlq/:id/replay`).

### 2.2 Получение данных лида через Meta Graph API
- **Reuse:** `LiveMetaLeadAdsProvider.getLeadById()` and `getAdMetadata()` (`GET https://graph.facebook.com/v27.0/{leadgen_id}?fields=...`).
- **M04.4 Delta:**
  - Keep `MARKETING_LEAD_ADS_PROVIDER=mock` and `MARKETING_LEAD_ADS_ENABLED=false` by default (fail-closed).
  - Support isolated **Page Access Token** via `META_LEAD_ADS_PAGE_TOKEN` (strictly separate from `META_ACCESS_TOKEN` `ads_read`).
  - Add safe preflight check `provider.verifyTokenScope()` (read-only `GET /debug_token` or `GET /{page_id}?fields=id,name`) without ever logging token values.

### 2.3 Проверка необходимых разрешений Meta
- Documented in full in [M04_4_PERMISSION_MATRIX.md](./M04_4_PERMISSION_MATRIX.md).
- Verify `leads_retrieval`, `pages_read_engagement`, `pages_manage_metadata`, `pages_show_list`, and **Leads Access Manager** assignment before any future Live switch.

### 2.4 Обработка очереди входящих заявок
- **Reuse:** `LeadQueueWorkerService.processNextJob()` (`FOR UPDATE SKIP LOCKED`, `locked_by + attempts` fencing).
- **M04.4 Delta:**
  - Add controlled on-demand trigger `POST /api/marketing/lead-ads/worker/run-once` (Admin / `marketing.leads.manage`, requires `MARKETING_LEAD_ADS_WORKER_ENABLED=true`).
  - Add optional bounded background poller inside `webhookSandboxServer.js` that starts **ONLY** when `MARKETING_LEAD_ADS_WORKER_ENABLED=true` (default `false`), with configurable `MARKETING_LEAD_ADS_POLL_INTERVAL_MS` (default `5000ms`), graceful `SIGTERM` stop, and periodic `recoverStuckJobs()`.

### 2.5 Нормализация контактных данных
- **Reuse:** `normalizeMetaLead()` (`leadNormalizer.service.js`) + `FormMappingRegistry` (`formMapping.service.js`).
- **M04.4 Delta:**
  - Replace the basic `extractField()` helper in `LeadQueueWorkerService.processNextJob()` with `normalizeMetaLead(lead, { formMappingRegistry })`.
  - Guarantee: Tajikistan 9-digit (`927000101`) → `+992927000101`, explicit international (`+7...`, `+998...`) preserved, ambiguous foreign numbers NEVER forced to `+992` → marked `NEEDS_REVIEW`, unknown Instant Form questions preserved in bounded `extraAnswers`.

### 2.6 Защита от повторного создания клиентов и лидов
- **Reuse:**
  - Level-1 Technical Dedup: `UNIQUE (external_source, external_lead_id)` in `mkt_lead_ingest_queue` and `mkt_lead_touchpoints`.
  - Level-2 Business Dedup: `evaluateBusinessDeduplication()` in `crmReuse.adapters.js`.
- **M04.4 Delta:**
  - Wire `SandboxCrmIntakeService` to enforce transactional contact/lead lookup by `phone_e164` + `project_id`:
    - Existing active lead in same `project_id` → `APPEND_REPEAT_TOUCHPOINT` (no duplicate lead!).
    - Existing contact in another `project_id` → `CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT` (preserves project isolation!).
    - Multiple active contacts with same phone → `HOLD_AMBIGUOUS_CONTACT` (never auto-merges by name!).
    - Missing/invalid phone → `NEEDS_REVIEW` (never creates broken client!).

### 2.7 Передача заявок в изолированную тестовую CRM (Sandbox Only)
- **Strict Isolation:** ZERO writes to Production TOZON CRM (`yeslzrrcwgcqfxhgbrqk`).
- **M04.4 Delta:**
  - Add draft migration `090_mkt_sandbox_crm_intake.sql` (for Marketing Sandbox Supabase `sxhbruwgjaeoritzpmkh` ONLY, with `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`):
    - `public.mkt_sandbox_contacts` (`id`, `phone_e164` UNIQUE, `full_name`, `email`, `preferred_language`, `created_at`)
    - `public.mkt_sandbox_managers` (`id`, `project_id`, `manager_name`, `is_active`, `last_assigned_at`, `assigned_count`)
    - `public.mkt_sandbox_leads` (`id`, `project_id`, `contact_id`, `assigned_manager_id`, `source_code`, `stage`, `intake_status`, `extra_answers_json`, `sla_due_at`, `created_at`, `updated_at`)
  - Implement `SandboxCrmIntakeRepository` + `SandboxCrmIntakeService` conforming to `LeadQueueWorkerService`'s `crmIntakeAdapter` contract so M05/Production can swap to real CRM `intake.service.js` without rewriting worker logic.

### 2.8 Назначение ответственного менеджера
- Implement atomic project-scoped Round-Robin assignment (`SELECT ... FROM public.mkt_sandbox_managers WHERE project_id = $1 AND is_active = TRUE ORDER BY last_assigned_at ASC NULLS FIRST, id ASC FOR UPDATE SKIP LOCKED LIMIT 1`).
- Calculate `sla_due_at` using `Asia/Dushanbe` working hours (`09:00–18:00`, `sla_first_contact_minutes` from `mkt_lead_channel_bindings`, default `15 min`).
- If no active manager exists for `project_id`, lead is still saved with `assigned_manager_id = NULL` and `intake_status = 'UNASSIGNED_NO_MANAGER'` (never drops the lead!).

### 2.9 Атрибуция рекламной кампании, объявления и формы
- **Reuse:** `mkt_lead_touchpoints` (`087`, append-only with immutability trigger).
- **M04.4 Delta:**
  - Link `mkt_lead_touchpoints.crm_lead_id` and `contact_id` to the created/matched `mkt_sandbox_leads.id` / `mkt_sandbox_contacts.id`.
  - Enrich missing `campaign_id` / `adset_id` via `provider.getAdMetadata({ adId })` (graceful fallback if unavailable on Meta Testing Tool).
  - Persist `meta_page_id`, `meta_ad_account_id`, `campaign_id`, `adset_id`, `ad_id`, `form_id`, `leadgen_id`, `source_code` (`FACEBOOK_LEAD_ADS` / `INSTAGRAM_LEAD_ADS`), and `external_created_at`.

### 2.10 Повторная обработка ошибок и восстановление пропущенных заявок
- **Reuse:** `mkt_lead_processing_attempts` (`089`), `mkt_lead_recovery_checkpoints` (`089`), `LeadRecoverySyncService`, `LeadQueueWorkerService.recoverStuckJobs()` & `replayDeadLetter()`.
- **M04.4 Delta:**
  - Expose authenticated on-demand `POST /api/marketing/lead-ads/recovery/sync` (requires `marketing.leads.manage` + `MARKETING_LEAD_ADS_RECOVERY_ENABLED=true` + project scope check).
  - Ensure worker crash between CRM lead creation and `markCompleted()` is 100% idempotent on retry (Level-1 `mkt_lead_touchpoints` unique constraint + Level-2 active lead match).

### 2.11 Межпроектная изоляция и защита персональных данных
- Every binding, lead, manager assignment, touchpoint, DLQ view, replay, and recovery sync checks `getAllowedMarketingProjectIds(req.user)` fail-closed.
- Raw PII (`full_name`, `phone_e164`, `email`) stored ONLY in `mkt_sandbox_contacts`; technical queue/logs/attempts/touchpoints store ONLY masked previews (`maskFullName`, `maskPhone`, `maskEmail`) and zero secrets.
- `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` on all new `090` tables.

### 2.12 Сквозное тестирование (`Meta → Webhook → Supabase → Worker → Sandbox CRM`)
- New test suite `src/modules/marketing/__tests__/m04_4_e2eLeadProcessing.test.js`:
  1. End-to-end synthetic FB & IG lead flow (Signed Webhook → Queue → Worker → Normalizer → Sandbox Contact + Lead + Manager Round-Robin + Immutable Touchpoint).
  2. Repeat lead same phone + same project → `APPEND_REPEAT_TOUCHPOINT` (no duplicate lead).
  3. Repeat lead same phone + different project → new project lead for existing contact (strict project isolation).
  4. Invalid / ambiguous foreign phone → `NEEDS_REVIEW` (no broken contact).
  5. Unknown page → `QUARANTINED` → bind page via API → replay → `COMPLETED`.
  6. Provider transient failure → `RETRY_PENDING` + attempt log → recovery → `COMPLETED`; non-retryable → `DEAD_LETTER` → manual replay.
  7. Recovery Sync checkpoint persistence + dedup with already-ingested webhook leads.
  8. Cross-project RBAC isolation across bindings, leads, DLQ, replay, and recovery endpoints.
  9. Zero secrets & zero raw PII in logs, queue payloads, and error messages.
  10. Full Marketing Regression & Sandbox DB Guard (`0` Production DB access).

---

## 3. Execution Order After Owner Approval

1. **M04.4A (Offline Sandbox Code & Tests — Mock Mode):** Migration `090`, `SandboxCrmIntakeRepository/Service`, `LeadQueueWorkerService` normalizer wiring, bindings/worker/recovery endpoints, and full E2E test suite in isolated PostgreSQL.
2. **M04.4B (Cloud Sandbox Apply — Mock Mode):** Owner applies `090` to `sxhbruwgjaeoritzpmkh`, deploys to Render with `MARKETING_LEAD_ADS_PROVIDER=mock` and `MARKETING_LEAD_ADS_WORKER_ENABLED=true` for synthetic cloud E2E verification.
3. **M04.4C (Optional Controlled Live Meta Test — Requires Separate Owner Sign-Off):** Only after Meta permissions & Page Access Token verification per [M04_4_PERMISSION_MATRIX.md](./M04_4_PERMISSION_MATRIX.md).
