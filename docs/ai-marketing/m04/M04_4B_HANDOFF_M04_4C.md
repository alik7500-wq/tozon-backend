# M04.4C — Detailed Implementation Plan: Live Meta Lead Ads Integration (Sandbox First)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Prerequisite:** **`M04_4B_COMPLETE`** & **`M04_4C_HANDOFF_READY`** (VERIFIED)  
**Status:** **PROPOSED — Awaiting Explicit Owner Approval Before Implementation**  
**Strict Guardrails:** `LIVE_META_BLOCKED`, `PRODUCTION_BLOCKED`, Permanent Worker OFF, zero changes to Production CRM / `main` / Instagram Direct / `POPUTKI.ONLINE`.

---

## 1. Objective of M04.4C

Safely validate **real read-only Meta Graph API `v27.0` Lead Ads retrieval** in Marketing Sandbox (`tozon-marketing-webhook-sandbox` + Supabase `sxhbruwgjaeoritzpmkh`) using a single controlled **Meta Lead Ads Testing Tool** lead (or owner-submitted test form lead) on the real TOZON PLAZA Facebook Page — **without** touching Production CRM, **without** launching paid ads, and **without** modifying the existing `ads_read` token.

---

## 2. Pre-Conditions (Owner Meta Business Setup)

1. **Permissions in App `TOZON AI Marketing` (`1693612795557994`):**
   - `leads_retrieval`
   - `pages_manage_metadata`
   - `pages_read_engagement`
   - `pages_show_list`
   - **Explicitly FORBIDDEN:** `ads_management`, `business_management`.
2. **Leads Access Manager:**
   - Business Settings → Integrations → Leads Access → assign System User `TozonMarketing` (`61597344994611`) and App `1693612795557994` to the real **TOZON PLAZA** Facebook Page.
3. **Dedicated Page Access Token (`META_LEAD_ADS_PAGE_TOKEN`):**
   - Generate a separate Page Access Token for the TOZON PLAZA Page; store ONLY in Render Environment (and gitignored local `.env.marketing.local` if local check is authorized).
   - Keep existing `META_ACCESS_TOKEN` (`ads_read`) completely untouched.
4. **Approved Working Schedule & SLA:**
   - Owner confirms real TOZON PLAZA working hours, weekend days, and SLA minutes (replacing `DEFAULT_TEST_SLA_SCHEDULE`).

---

## 3. Phased Technical Plan (M04.4C)

### Phase 1: Token & Page Scope Preflight (Read-Only, Zero Lead PII)
- Add `verifyLiveLeadAdsToken()` to `LiveMetaLeadAdsProvider`:
  - `GET /v27.0/{page_id}?fields=id,name` with `META_LEAD_ADS_PAGE_TOKEN` (confirms valid Page token & Page ownership).
  - `GET /v27.0/{page_id}/leadgen_forms?fields=id,name,status&limit=5` (confirms `leads_retrieval` + Leads Access Manager access).
  - Never logs token values or lead PII.
- Confirm Page webhook subscription (`POST /{page_id}/subscribed_apps?subscribed_fields=leadgen` already active or verified read-only via `GET /{page_id}/subscribed_apps`).

### Phase 2: Bind Real TOZON PLAZA Page in Sandbox Only
- Insert active binding in Sandbox `sxhbruwgjaeoritzpmkh`:
  `project_id = 3` (TOZON PLAZA) ↔ real `meta_page_id` (and optional `meta_form_id`) in `public.mkt_lead_channel_bindings`.
- Keep all other pages automatically routed to `QUARANTINED`.

### Phase 3: Controlled Live Meta Test Lead Retrieval (1 Synthetic Owner Test Lead)
- Owner submits **1 test lead** via **Meta Lead Ads Testing Tool** on the TOZON PLAZA Instant Form (synthetic test phone/name only, no real buyer PII).
- Verify live Render receives signed `POST /api/marketing/webhooks/meta-leadgen` → `LEAD_EVENT_ENQUEUED` (`project_id = 3`, `status = RECEIVED`) in `sxhbruwgjaeoritzpmkh`.
- Run **1 controlled single-job Live Worker execution** (`MARKETING_LEAD_ADS_ENABLED=true`, `MARKETING_LEAD_ADS_PROVIDER=live`, `maxJobs = 1`):
  - Fetches `GET /v27.0/{leadgen_id}?fields=id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data`.
  - Normalizes RU/TG fields via `normalizeMetaLead` + `FormMappingRegistry`.
  - Persists contact, lead, Round-Robin manager assignment, SLA, and immutable `mkt_lead_touchpoints` in Sandbox `sxhbruwgjaeoritzpmkh`.
  - Records `UNVERIFIED_ON_TEST_TOOL` for `campaign_id`/`ad_id` if Meta Testing Tool omits ad IDs (per M04.2B Owner Decision).
- Immediately reset `MARKETING_LEAD_ADS_ENABLED=false` and `MARKETING_LEAD_ADS_PROVIDER=mock` after verification.

### Phase 4: Controlled Live Recovery Sync Verification
- Run 1 bounded read-only `LeadRecoverySyncService.syncForm()` (`maxPages = 1`, `windowDays = 1`) for the test Instant Form.
- Verify the test lead is deduplicated (`duplicates = 1`, `newEnqueued = 0`) and checkpoint is persisted in `public.mkt_lead_recovery_checkpoints`.

### Phase 5: Security Audit, PII Scrubbing Check & M04.4C Report
- Audit Render Application Logs, `mkt_lead_ingest_queue.sanitized_payload`, `mkt_lead_processing_attempts`, and `mkt_lead_touchpoints` for **zero** tokens, secrets, or unmasked PII.
- Run full Marketing Regression & Sandbox DB Guard.
- Deliver `M04_4C_LIVE_ACCEPTANCE_REPORT.md` before any discussion of M05 (Marketing Finance / ROI) or Production rollout.
