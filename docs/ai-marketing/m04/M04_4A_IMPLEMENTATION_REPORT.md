# M04.4A — Lead Processing & Isolated Sandbox CRM Integration Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Mode:** `MOCK` (`MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`)  
**Previous Control SHAs:** Backend `4aa9aa339dc59c707a6fabdb44a888cc21e5ec73` / Frontend `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Delivered Components (Zero Duplication of Existing M04.1–M04.3 Code)

1. **Channel Bindings Management (`GET/POST/PATCH /api/marketing/lead-ads/bindings`):**
   - Extended `LeadQueueRepository` (`listBindings`, `getBindingById`, `upsertChannelBinding`, `updateBinding`, `listBindingAuditLog`) with `409 MARKETING_BINDING_CONFLICT` protection, `mkt_lead_binding_audit_log` audit trail (`CREATED`/`UPDATED`/`ACTIVATED`/`DEACTIVATED`), and strict project-scoped RBAC (`marketing.leads.view` / `marketing.leads.manage`).
   - Unknown pages/forms remain isolated in `QUARANTINED` (never auto-routed to CRM).
2. **RU/TG Lead Normalization in Worker (`LeadQueueWorkerService.processNextJob`):**
   - Integrated existing `normalizeMetaLead()` and `FormMappingRegistry` directly into `LeadQueueWorkerService`.
   - Added RU/TG aliases for `budget` (`бюджет`, `буҷа`, `маблағ`) and `paymentMethod` (`способ_оплаты`, `тарзи_пардохт`) alongside ФИО, phone E.164, language, project, rooms, down payment, payment term, and Meta attribution IDs.
   - Missing or ambiguous foreign numbers are routed to `NEEDS_REVIEW` without fabricating values.
3. **Isolated Sandbox CRM Migration (`090_mkt_sandbox_crm_intake.sql` + `.down.sql`):**
   - Created `public.mkt_sandbox_contacts`, `public.mkt_sandbox_managers`, `public.mkt_sandbox_leads`, and `public.mkt_lead_binding_audit_log`.
   - Enforced `ENABLE + FORCE ROW LEVEL SECURITY`, `REVOKE ALL` from `PUBLIC`/`anon`/`authenticated`, partial unique index `uq_mkt_sc_active_phone` and `uq_mkt_sl_active_contact_project` (concurrent dedup protection while allowing same contact across different projects), and safe rollback.
   - **NOT applied to cloud Supabase (`sxhbruwgjaeoritzpmkh`) yet** — awaits owner approval for M04.4B.
4. **Business Deduplication, Round-Robin Assignment & Asia/Dushanbe SLA (`SandboxCrmIntakeService`):**
   - Reused `evaluateBusinessDeduplication()` (`crmReuse.adapters.js`): repeat touchpoint in same project updates `last_*` attribution & `touchpoint_count` while **preserving `assigned_manager_id` and `first_*` attribution**; cross-project interest creates a separate lead for the existing contact; ambiguous matches go to `HOLD_AMBIGUOUS_CONTACT`.
   - Atomic Round-Robin via `FOR UPDATE SKIP LOCKED` on active project managers only (inactive managers excluded; `UNASSIGNED_NO_MANAGER` fallback if none active).
   - Deterministic `calculateAsiaDushanbeSlaDueAt()` respecting `09:00–18:00` UTC+5 working hours.
5. **Controlled Endpoint Triggers & Read API (`leadAds.router.js`):**
   - `POST /api/marketing/lead-ads/worker/run-once` (RBAC + `MARKETING_LEAD_ADS_WORKER_ENABLED` + rate limit `429` + in-flight mutex `409` + zero-PII structured logs).
   - `POST /api/marketing/lead-ads/recovery/sync` (RBAC + `MARKETING_LEAD_ADS_RECOVERY_ENABLED` + rate limit `429` + project scope check + zero-PII structured logs).
   - `GET /api/marketing/lead-ads/sandbox-leads` (RBAC + project scope + masked PII preview).

---

## 2. Verification & Regression Results

- New M04.4A E2E suite (`m04_4_e2eLeadProcessing.test.js`): **4/4 PASS** (migration 090 + rollback + RLS/FORCE RLS, bindings CRUD + conflict + audit + RBAC, full RU/TG E2E + Round-Robin + Asia/Dushanbe SLA + repeat/cross-project dedup + `NEEDS_REVIEW`, feature flags OFF + rate limit + parallel dedup race + zero PII/secrets in logs).
- Full Marketing Regression + Sandbox DB Guard (`src/modules/marketing/__tests__`): **21/21 files, 135/135 tests PASS**, `0` Production DB connections.

---

## 3. Isolation & Next Step (M04.4B Cloud Sandbox)

- Production CRM, `main`, Production DB (`yeslzrrcwgcqfxhgbrqk`), Instagram Direct, and `POPUTKI.ONLINE` untouched.
- Cloud Supabase `sxhbruwgjaeoritzpmkh` untouched (migration `090` tested locally only); Live Meta API & Worker remain OFF by default.
- **Ready for M04.4B (upon owner approval):** apply `090_mkt_sandbox_crm_intake.sql` in `sxhbruwgjaeoritzpmkh` SQL Editor and run synthetic Mock-mode cloud E2E verification on Render Sandbox.

---

## 4. Final Statuses

- `M04_4A_COMPLETE`
- `M04_4B_READY` *(awaits owner approval to apply migration `090` to Sandbox Supabase `sxhbruwgjaeoritzpmkh`)*
- `SANDBOX_CRM_ISOLATED_VERIFIED`
- `MARKETING_REGRESSION_VERIFIED` *(21/21 files, 135/135 tests PASS)*
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
