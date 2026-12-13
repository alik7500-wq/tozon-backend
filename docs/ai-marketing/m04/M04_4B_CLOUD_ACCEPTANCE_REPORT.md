# M04.4B — Cloud Sandbox Acceptance Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Target Supabase Sandbox:** `sxhbruwgjaeoritzpmkh` (`tozon-marketing-sandbox`, `eu-central-1`, org `TOZON AI Marketing`)  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Deployed Backend SHA on Render:** `0bf54867db2a691874be3832d0920b26df9808e8`  
**Frontend SHA:** `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Confirmed Cloud & Local Verification Results

| Item | Environment | Result | Evidence |
|---|---|---|---|
| Cloud Migration `090_mkt_sandbox_crm_intake.sql` | **Live Cloud Supabase (`sxhbruwgjaeoritzpmkh`)** | **VERIFIED** | Applied by owner; pre-migration snapshot saved; existing Meta test queue row preserved untouched. |
| 10-Table RLS, FORCE RLS & Client Privilege Revocation | **Live Cloud Supabase (`sxhbruwgjaeoritzpmkh`)** | **VERIFIED** | All 10 `mkt_*` tables have `RLS = true`, `FORCE RLS = true`, and zero `SELECT`/`INSERT` privileges for `PUBLIC`, `anon`, `authenticated`. |
| Synthetic Managers Seeded | **Live Cloud Supabase (`sxhbruwgjaeoritzpmkh`)** | **VERIFIED** | 6 synthetic managers created (5 active: 3 in Project 101 + 2 in Project 102; 1 inactive in Project 101). |
| Render Deploy & Live `/health` | **Live Render Cloud** | **VERIFIED** | `HTTP 200`: `ok: true`, `dbReachable: true`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `ephemeralStorage: false`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `dbPort: 6543`. |
| `MARKETING_SANDBOX_CRM_INTAKE_ENABLED=true` observability on `/health` | **Code Updated (awaiting redeploy)** | **READY** | Added boolean `sandboxCrmIntakeEnabled` field to `/health` in `webhookSandboxServer.js` (no secrets). |
| All 18 E2E Scenarios + Per-Project SLA + Full Regression | **Isolated PostgreSQL (PGlite)** | **VERIFIED** | `22/22` files, `139/139` tests PASS, `0` Production DB connections. |
| **Live Cloud E2E Webhook → Controlled Mock Worker → Cloud Sandbox CRM** | **Live Render + Cloud Supabase** | **AWAITING OWNER AUTHORIZATION** | Per M04.4B §2 rule, requires separate owner authorization before running the temporary controlled Mock Worker (`scripts/runM044bCloudE2e.mjs --i-approve-controlled-mock-worker`) and keeping Render `workerEnabled=false`. |

---

## 2. Exact Action List Requesting Owner Authorization (Controlled Mock Worker Test)

Before claiming Cloud E2E `VERIFIED` statuses, the following exact steps are required (zero real Meta API calls, zero permanent worker, zero changes to existing Meta test event):

1. **(Optional, for `/health` check #1):** Click **Manual Deploy → Deploy latest commit** on Render `tozon-marketing-webhook-sandbox` so `/health` exposes `sandboxCrmIntakeEnabled: true` (while keeping `workerEnabled: false`, `isMock: true`, `MARKETING_LEAD_ADS_ENABLED=false`).
2. **Approve and run the controlled one-shot Mock E2E script** (zero-echo prompts for DB password and Meta App Secret; uses `MockMetaLeadAdsProvider` ONLY):
   ```powershell
   cd D:\tozon-crm-marketing\server
   node scripts/runM044bCloudE2e.mjs --i-approve-controlled-mock-worker
   ```
   What this script executes:
   - Verifies live Render `/health` (`200 ok=true, dbReachable=true, isMock=true`).
   - Sends 12 HMAC-SHA256 signed synthetic webhooks + 1 duplicate webhook over HTTPS to live Render `/api/marketing/webhooks/meta-leadgen` (9 independent RU/TG leads for Project 101, 1 repeat lead, 1 cross-project lead for Project 102, 1 invalid-phone `NEEDS_REVIEW` lead).
   - Runs a single controlled in-process Mock Worker batch against `sxhbruwgjaeoritzpmkh` (processing ONLY the newly enqueued synthetic events; leaves existing quarantined Meta test event untouched; Render `workerEnabled` remains `false`).
   - Prints zero-secret Cloud SQL reconciliation (Round-Robin 3-3-3 across active managers, `0` to inactive manager, `completed_queue`, `sandbox_leads_created`, `needs_review_leads`, `touchpoints_recorded`, `quarantined_preserved`).

---

## 3. Current Statuses (Strict Evidence Policy — No Unverified Claims)

- `CLOUD_MIGRATION_090_VERIFIED` — **VERIFIED**
- `CLOUD_DATABASE_SECURITY_VERIFIED` — **VERIFIED** (10/10 tables RLS + FORCE RLS + REVOKE confirmed in `sxhbruwgjaeoritzpmkh`)
- `LOCAL_E2E_18_SCENARIOS_VERIFIED` — **VERIFIED** (`22/22` files, `139/139` tests PASS)
- `CLOUD_SANDBOX_CRM_VERIFIED` — **PENDING** *(awaits owner authorization & run of `runM044bCloudE2e.mjs`)*
- `CLOUD_LEAD_PROCESSING_VERIFIED` — **PENDING** *(awaits controlled Mock Worker run)*
- `CLOUD_MANAGER_ASSIGNMENT_VERIFIED` — **PENDING** *(awaits controlled Mock Worker run)*
- `CLOUD_BUSINESS_DEDUPLICATION_VERIFIED` — **PENDING** *(awaits controlled Mock Worker run)*
- `CLOUD_PROJECT_ISOLATION_VERIFIED` — **PENDING** *(awaits controlled Mock Worker run)*
- `M04_4B_BLOCKED` *(flips to `M04_4B_COMPLETE` & `M04_4C_HANDOFF_READY` immediately after owner executes `runM044bCloudE2e.mjs`)*
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
