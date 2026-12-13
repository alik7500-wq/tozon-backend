# M04.4C — Phase C1 Meta API Preflight Report (PREPARED — Awaiting Owner Page Token Run)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**App:** `TOZON AI Marketing` (`App ID: 1693612795557994`)  
**Business Portfolio:** `Tozon_Plaza` (`1837125720756139`)  
**Ad Account:** `act_1487124836940471`  
**Graph API Version:** `v27.0`  
**Mode:** `MOCK` (`MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `LIVE_META_BLOCKED`)

---

## 1. Local Preflight Readiness Check

- `META_LEAD_ADS_PAGE_TOKEN` is **NOT** stored locally (`HAS_LOCAL_PAGE_TOKEN=False`) and **NOT** committed to Git (proper secret isolation).
- Existing `META_ACCESS_TOKEN` (`ads_read`) remains completely untouched.
- Added strictly GET-only C1 preflight methods to `LiveMetaLeadAdsProvider` (`src/modules/marketing/leadAds/liveMetaLeadAds.provider.js`):
  - `inspectTokenScopes({ appId, appSecret })` → `GET /v27.0/debug_token` (checks validity, token type, expiry, granted scopes vs `META_LEAD_ADS_PERMISSION_POLICY`).
  - `validateConnection({ pageId })` → `GET /v27.0/{page_id}?fields=id,name` (confirms Page ownership).
  - `listPageLeadForms({ pageId, limit })` → `GET /v27.0/{page_id}/leadgen_forms` (confirms `leads_retrieval` + Leads Access Manager without fetching buyer PII).
  - `checkLeadgenSubscription({ pageId, appId })` → `GET /v27.0/{page_id}/subscribed_apps` (confirms `leadgen` subscription without mutating settings).
- All 4 methods verified offline via local Mock Graph API `v27.0` server (`m04_4c_livePreflightAndE2ePrep.test.js` 3/3 PASS, 100% `GET`-only).

---

## 2. Owner Step-by-Step C1 Live Preflight Instruction

1. In **Meta Business Settings (`1837125720756139`)**:
   - **Accounts → Pages:** copy the numeric **TOZON PLAZA Facebook Page ID**.
   - **Integrations → Leads Access:** assign System User `TozonMarketing` (`61597344994611`) and App `TOZON AI Marketing` (`1693612795557994`) to the TOZON PLAZA Page.
   - **Users → System Users → `TozonMarketing` → Generate Token:** select App `TOZON AI Marketing`, grant ONLY `leads_retrieval`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list` (do **NOT** select `ads_management` or `business_management`), then exchange/select the **Page Access Token** for TOZON PLAZA.
2. Run the zero-echo read-only preflight script locally (never prints tokens or PII):
   ```powershell
   cd D:\tozon-crm-marketing\server
   node scripts/runM044cPreflight.mjs --page-id=<TOZON_PLAZA_PAGE_ID>
   ```
3. Confirm output shows `C1 PREFLIGHT RESULT: C1_READY_FOR_C2_C3` and share the non-secret summary (Page ID, Form IDs, `leadgenSubscribed: true`, `policyEval.ready: true`) before authorizing Phase C3 Live E2E.

---

## 3. Status

- `C1_PREFLIGHT_TOOLING_VERIFIED` *(offline mock Graph v27.0 PASS)*
- `C1_LIVE_PREFLIGHT_PENDING_OWNER_RUN`
