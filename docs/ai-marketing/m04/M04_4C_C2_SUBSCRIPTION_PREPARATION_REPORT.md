# M04.4C Phase C2 — Page Leadgen Subscription Preparation Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Previous Backend SHA:** `1320847880f6548dd7c62ffeff7c78a48928827c`  
**Frontend SHA:** `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Verified Meta Entities (C1 Confirmed)

- **Business Portfolio:** `Tozon_Plaza` (`1837125720756139`)
- **App:** `TOZON AI Marketing` (`1693612795557994`)
- **Facebook Page:** `TOZON PLAZA` (`1353508414520413`) — deprecated wrong ID `2641662619923473` explicitly blocked in code
- **Ad Account:** `act_1487124836940471`
- **System User:** `TozonMarketing` (token valid until `2027-02-11`, Graph API `v27.0`)
- **Confirmed Scopes:** `ads_read`, `leads_retrieval`, `pages_manage_ads`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list`, `public_profile` (zero `ads_management` / `business_management`)

---

## 2. Implemented C2.1 / C2.2 Components

1. **Updated Permission Policy (`liveMetaLeadAds.provider.js`):**
   - Added `pages_manage_ads` to `META_LEAD_ADS_PERMISSION_POLICY.mandatory`.
   - `LiveMetaLeadAdsProvider` remains strictly **100% GET-only**.
2. **Isolated Subscription Service (`src/modules/marketing/leadAds/pageSubscription.service.js`):**
   - `runPageLeadgenSubscription()` defaults strictly to `mode = 'dry-run'` (zero POST).
   - Validates `pageId === '1353508414520413'` (rejects `2641662619923473`), `appId === '1693612795557994'`, token validity, and mandatory scopes.
   - Exchanges `SYSTEM_USER` token → Page Access Token in memory via GET.
   - Checks existing `subscribed_apps`: merges `leadgen` with existing fields (never deletes other subscriptions) and skips POST if `leadgenSubscribed === true` (`ALREADY_SUBSCRIBED`).
   - In `execute` mode: sends at most **1** non-retried `POST /v27.0/1353508414520413/subscribed_apps` (`subscribed_fields=...`) and immediately verifies via `GET`.
3. **Zero-Echo CLI (`scripts/runM044cSubscribePage.mjs`):**
   - Default mode: `dry-run` (no POST).
   - Execute mode requires explicit `--execute --i-confirm-dry-run-passed`.
4. **Tests (`src/modules/marketing/__tests__/m04_4c_c2_pageSubscription.test.js`):**
   - 4/4 PASS covering dry-run zero-POST, wrong/deprecated Page ID, wrong App ID, invalid token, single execute POST + GET verification, and duplicate POST skip.

---

## 3. Safe Rollback Procedure

If `leadgen` subscription ever needs to be removed without touching other apps:
- Option A (UI): Meta Developers → App `1693612795557994` → Webhooks → `Page` → Unsubscribe `leadgen`, OR Page Settings → Business Integrations.
- Option B (API, only if explicitly approved by owner): `POST /v27.0/1353508414520413/subscribed_apps` with `subscribed_fields` omitting `leadgen` (or `DELETE /v27.0/1353508414520413/subscribed_apps` with Page Access Token if no other fields are subscribed).

---

## 4. Statuses

- `TOKEN_VALIDITY_VERIFIED` — **VERIFIED**
- `PAGE_ACCESS_VERIFIED` — **VERIFIED**
- `PAGE_TOKEN_EXCHANGE_VERIFIED` — **VERIFIED**
- `LEAD_FORMS_ACCESS_VERIFIED` — **VERIFIED** *(empty array `[]`)*
- `PAGE_SUBSCRIPTION_DRY_RUN_READY` — **READY**
- `PAGE_SUBSCRIPTION_VERIFIED` — **BLOCKED** *(awaiting owner dry-run review + explicit execute approval)*
- `TEST_LEAD_FORM_READY` — **BLOCKED** *(awaiting owner creation of `TOZON PLAZA — CRM Integration Test`)*
- `E2E_TEST_READY` — **READY (Mock/Offline) / BLOCKED (Live pending subscription & test form)**
- `M04_4C_C2_READY` — **READY (Preparation Complete)**
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
