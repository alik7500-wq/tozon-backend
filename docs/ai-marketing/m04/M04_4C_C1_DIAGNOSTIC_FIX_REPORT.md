# M04.4C — C1 Live Preflight Diagnostic Fix Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Previous SHA:** `1c276873399970b1262dd455689784b52d40600b`  
**Target Meta App / Page:** App `1693612795557994` (`TOZON AI Marketing`) / Page `2641662619923473`

---

## 1. Confirmed Live Preflight Facts (Step `[1/5]` PASS)

Owner's `SYSTEM_USER` token passed `/v27.0/debug_token`:
- `isValid: true`
- `type: SYSTEM_USER`
- `appId: 1693612795557994`
- `expiresAtIso: 2027-02-11T22:17:03.000Z`
- `policyEval.ready: true` (`missingMandatory: []`, `presentForbidden: []`)

---

## 2. Root Cause of `INVALID_RESPONSE`

1. **SYSTEM_USER Token vs Page-Only Graph API Endpoints:**
   - Meta Graph API endpoints `GET /{page_id}/leadgen_forms` and `GET /{page_id}/subscribed_apps` require a **Page Access Token** rather than a raw `SYSTEM_USER` token. When a `SYSTEM_USER` token is sent directly, Meta responds with HTTP `400` and `code: 210` (`"(#210) A page access token is required to request this resource"`).
2. **Missing `code: 210` Mapping & Dropped Error Diagnostics in `classifyMetaLeadError()`:**
   - Previously `classifyMetaLeadError()` did not classify `code: 210` (or other non-mapped HTTP 400 Meta errors) and fell through to generic `INVALID_RESPONSE` (HTTP `502`) while discarding `httpStatus`, `metaCode`, `metaSubcode`, `metaType`, `fbtrace_id`, and the sanitized error message.
3. **Single `try/catch` in `runM044cPreflight.mjs`:**
   - The script aborted on the first failing endpoint without isolating which step failed or printing safe Meta error diagnostics.

---

## 3. Fixes Implemented (Strictly GET-Only, Zero Secrets)

1. **`src/modules/marketing/leadAds/liveMetaLeadAds.provider.js`:**
   - Added `PAGE_TOKEN_REQUIRED` classification for Meta `code: 210`.
   - Attached zero-secret `metaDiagnostics` (`httpStatus`, `metaCode`, `metaSubcode`, `metaType`, `fbtraceId`, `responseKeys`, `safeErrorSummary`) to every `MarketingApiError` thrown by `_getJson()` (including non-JSON bodies).
   - Added strictly GET-only `resolvePageAccessToken({ pageId })`:
     - Primary: `GET /v27.0/{page_id}?fields=id,name,access_token`
     - Fallback: `GET /v27.0/me/accounts?fields=id,name,access_token&limit=100`
     - Stores resolved Page Access Token strictly in memory (`_resolvedPageAccessToken`), adds it to `_knownSecrets()` for redaction, and never prints/returns it.
   - Updated `listPageLeadForms()`, `checkLeadgenSubscription()`, `getLeadById()`, and `getFormLeads()` to use `_effectivePageToken()` and handle empty `data: []` cleanly.
2. **`scripts/runM044cPreflight.mjs`:**
   - Separated diagnostics into 5 independent steps:
     1. `[1/5] debug_token`
     2. `[2/5] Page Info`
     3. `[3/5] Page Access Token Exchange (GET-only)` (auto-runs when `type !== 'PAGE'`)
     4. `[4/5] leadgen_forms`
     5. `[5/5] subscribed_apps`
   - Prints safe per-step `metaDiagnostics` on any failure without ever printing tokens, App Secret, or PII.
3. **Mock Tests (`m04_4c_livePreflightAndE2ePrep.test.js`):**
   - Added test #4 covering `SYSTEM_USER` direct exchange, `/me/accounts` fallback, `PAGE_TOKEN_REQUIRED` (`210`) with `fbtraceId`/`subcode`, empty `data: []`, and non-JSON HTML error handling (100% `GET`-only verified).

---

## 4. Regression & Owner Re-Run Command

- Full Marketing Regression + Sandbox DB Guard (`src/modules/marketing/__tests__`): **23/23 files, 143/143 tests PASS**, `0` Production DB connections.
- Re-run command for owner (read-only, zero-echo):
  ```powershell
  cd D:\tozon-crm-marketing\server
  node scripts/runM044cPreflight.mjs --page-id=2641662619923473
  ```

---

## 5. Final Statuses

- **`TOKEN_VALIDITY_VERIFIED`**
- **`TOKEN_PERMISSION_SCOPES_VERIFIED`**
- **`C1_DIAGNOSTIC_FIX_READY`**
- **`LIVE_META_BLOCKED`**
- **`PRODUCTION_BLOCKED`**
