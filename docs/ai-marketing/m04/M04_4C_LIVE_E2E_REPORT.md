# M04.4C — Controlled Live E2E Report (PREPARED — Awaiting Owner Live Authorization)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Target Chain:** `Meta Lead Ads Testing Tool → Render Webhook → Supabase Sandbox (sxhbruwgjaeoritzpmkh) → LiveMetaLeadAdsProvider → LeadNormalizer → SandboxCrmIntakeService → Round-Robin Manager`

---

## 1. Automated Preparation Verification (Local Mock Graph v27.0 Server)

- Tested in `m04_4c_livePreflightAndE2ePrep.test.js` #3 (**PASS**):
  - Real-format `lead_test_tool_001` (without `campaign_id`/`ad_id`, matching Meta Lead Ads Testing Tool behavior) received via signed HMAC-SHA256 webhook → enqueued in PostgreSQL (`project_id = 3`).
  - Processed by `LiveMetaLeadAdsProvider` (100% `GET`-only) → `normalizeMetaLead` (`phoneE164 = +992927004455`, `preferredLanguage = tg`) → `SandboxCrmIntakeService` (`CREATE_CONTACT_AND_LEAD`, `ASSIGNED` to Project 3 active manager, SLA calculated).
  - Missing ad IDs flagged transparently as `UNVERIFIED_ON_TEST_TOOL` without fabricating identifiers.

---

## 2. Controlled Live Execution Procedure (Requires Separate Owner Authorization)

After Phase C1 preflight passes and owner explicitly approves Live E2E:

1. In **Meta Lead Ads Testing Tool**, select the **TOZON PLAZA** Page and test Instant Form, and click **Create lead** (synthetic test name/phone ONLY, no real buyer PII).
2. Confirm in Render Logs that `POST /api/marketing/webhooks/meta-leadgen` returned `HTTP 200` and enqueued the event.
3. Run the controlled single-lead Live E2E + Recovery Sync script (processes AT MOST 1 lead; permanent worker on Render stays OFF):
   ```powershell
   cd D:\tozon-crm-marketing\server
   node scripts/runM044cLiveE2e.mjs --i-approve-live-meta-test-lead --page-id=<TOZON_PLAZA_PAGE_ID> --form-id=<FORM_ID> --project-id=3
   ```

---

## 3. Status

- `C3_LIVE_E2E_PREP_VERIFIED` *(local Mock Graph v27.0 PASS)*
- `C3_LIVE_E2E_PENDING_OWNER_AUTHORIZATION`
- `LIVE_META_BLOCKED`
