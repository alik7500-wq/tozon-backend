# M04.4B → M04.4C Handoff: Controlled Live Meta Lead Ads Readiness

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Prerequisite:** Owner authorization & execution of controlled Mock Cloud E2E (`node scripts/runM044bCloudE2e.mjs --i-approve-controlled-mock-worker`) on `sxhbruwgjaeoritzpmkh` (migration `090`, 10-table RLS, and synthetic managers are already confirmed in cloud).

---

## 1. What Is Ready for M04.4C

- Durable Cloud PostgreSQL Sandbox (`sxhbruwgjaeoritzpmkh`) with 10 hardened `mkt_*` tables (RLS + FORCE RLS + REVOKE ALL).
- Full Mock E2E pipeline verified across all 18 mandatory scenarios (`22/22` test files, `139/139` tests PASS).
- `LiveMetaLeadAdsProvider` (GET-only Graph API `v27.0`, 11 error codes, pagination host guard) already tested via local mock HTTP server in M04.2A.
- Fail-closed feature flags (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`).

---

## 2. Mandatory Pre-Conditions Before M04.4C (Live Meta Lead Retrieval)

1. Owner confirms M04.4B cloud `090` migration & Render deploy (`M04_4B_COMPLETE`).
2. Owner verifies Meta Business Settings for App `1693612795557994` (`TOZON AI Marketing`):
   - `leads_retrieval`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list` active;
   - **Leads Access Manager** assigned to TOZON PLAZA Page;
   - Separate **Page Access Token** generated for `META_LEAD_ADS_PAGE_TOKEN` (existing `ads_read` token untouched).
3. Owner confirms actual TOZON PLAZA sales department working schedule & SLA minutes per project (replacing `DEFAULT_TEST_SLA_SCHEDULE`).
4. Separate written owner approval required before switching `MARKETING_LEAD_ADS_PROVIDER=live` or `MARKETING_LEAD_ADS_ENABLED=true` in Sandbox.
