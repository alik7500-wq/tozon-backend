# M04.4C — Meta Permission & App Review Verification Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**App:** `TOZON AI Marketing` (`1693612795557994`, Graph API `v27.0`)

---

## 1. Mandatory vs Optional vs Forbidden Permissions (Meta Graph API v27.0)

Enforced programmatically in `META_LEAD_ADS_PERMISSION_POLICY` and `evaluateMetaPermissionScopes()` (`src/modules/marketing/leadAds/liveMetaLeadAds.provider.js`):

| Category | Permission | Why Needed / Prohibited | App Review Requirement |
|---|---|---|---|
| **Mandatory** | `leads_retrieval` | `GET /{leadgen_id}` and `GET /{form_id}/leads` | Standard Access works for own Business Portfolio Pages in Dev/Test mode; Advanced Access needed only for external third-party client Pages |
| **Mandatory** | `pages_manage_metadata` | Subscribe Page to `leadgen` webhook & verify `/{page_id}/subscribed_apps` | Same as above (already ready for testing) |
| **Mandatory** | `pages_read_engagement` | Required by Meta alongside `leads_retrieval` to read Page-owned lead forms & metadata | Same as above |
| **Mandatory** | `pages_show_list` | Required to enumerate Pages & issue Page Access Token | Same as above |
| **Mandatory Asset Assignment** | **Leads Access Manager** | Explicitly authorizes App/System User to read leads of the specific TOZON PLAZA Page | Configured in Business Settings → Integrations → Leads Access (no App Review needed for own Business) |
| **Optional (Separate Token)** | `ads_read` | Already active on separate `META_ACCESS_TOKEN` for M01/M02 insights; do NOT mix with Lead Ads Page token | Already verified in M00.3/M01 |
| **FORBIDDEN** | `ads_management` | Mutates ads/budgets — strictly prohibited | **BLOCKED by `evaluateMetaPermissionScopes()`** |
| **FORBIDDEN** | `business_management` | Mutates Business Manager assets — strictly prohibited | **BLOCKED by `evaluateMetaPermissionScopes()`** |

---

## 2. Verification Status

- Automated policy evaluation (`evaluateMetaPermissionScopes`): **VERIFIED** (`m04_4c_livePreflightAndE2ePrep.test.js` #1 PASS — detects missing mandatory scopes and rejects `ads_management`/`business_management`).
- Live `/debug_token` verification on real Page token: **PENDING OWNER RUN** (`node scripts/runM044cPreflight.mjs --page-id=<TOZON_PLAZA_PAGE_ID>`).
