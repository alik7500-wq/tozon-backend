# M04.4B — Cloud Sandbox Acceptance Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Target Supabase Sandbox:** `sxhbruwgjaeoritzpmkh` (`tozon-marketing-sandbox`, `eu-central-1`, org `TOZON AI Marketing`)  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Previous Control SHAs:** Backend `940f71871c58aa4ece2fb0b88971628b6b569918` / Frontend `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Live Cloud & Local Verification Summary

| Verification Item | Environment | Result | Notes |
|---|---|---|---|
| Control SHAs & clean Git (`feat/ai-marketing`) | Local Sandbox | **PASS** | Server `940f7187`, Client `2bf28b49`, clean working trees. |
| Live Render `/health` | **Live Render Cloud** | **PASS** | `HTTP 200`: `ok: true`, `dbReachable: true`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `ephemeralStorage: false`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `dbHost: "aws-1-eu-central-1.pooler.supabase.com"`, `dbPort: 6543`. |
| All 18 E2E Scenarios + Per-Project SLA + Weekend Calendar | Isolated PostgreSQL (PGlite + file-backed restart) | **PASS (18/18)** | Covered in `m04_4b_full18Scenarios.test.js` & `m04_4_e2eLeadProcessing.test.js` (see `M04_4B_E2E_TEST_REPORT.md`). |
| 10-Table RLS/FORCE RLS/REVOKE/Views/RPC Audit | Isolated PostgreSQL | **PASS (10/10)** | Verified in `m04_4b_full18Scenarios.test.js` (see `M04_4B_DATABASE_SECURITY_REPORT.md`). |
| Full Marketing Regression + Sandbox DB Guard | Automated Suite | **PASS (22/22 files, 139/139 tests)** | `0` Production DB connections; `m03_4_sandboxDbGuard.test.js` 4/4 PASS. |
| Cloud Migration `090` Apply (`sxhbruwgjaeoritzpmkh`) & Render Manual Deploy | **Requires Owner Credentials** | **PENDING OWNER EXECUTION** | Antigravity does NOT hold `MARKETING_SANDBOX_DB_PASSWORD`, `META_LEAD_ADS_APP_SECRET`, or Render deploy tokens locally. Exact 1-command zero-echo runner provided below. |

---

## 2. Exact Owner Cloud Execution Steps (Zero Secrets Exposed)

1. **Apply `090_mkt_sandbox_crm_intake.sql` + Pre-Check Backup + 10-Table Security Audit + Synthetic Manager Seed in `sxhbruwgjaeoritzpmkh`:**
   ```powershell
   cd D:\tozon-crm-marketing\server
   node scripts/runM044bCloudAcceptance.mjs --seed-synthetic
   ```
   *(Prompts for DB password silently with zero echo, verifies target ref = `sxhbruwgjaeoritzpmkh`, saves pre-migration metadata backup, preserves existing Meta test event, applies `090`, audits all 10 `mkt_*` tables for `RLS=true`, `FORCE RLS=true`, `pub_sel=false`, `anon_sel=false`, `auth_sel=false`, and seeds synthetic managers.)*
2. **Deploy Latest `feat/ai-marketing` Commit to Render (`tozon-marketing-webhook-sandbox`):**
   - In Render → Environment, keep `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.
   - Set `MARKETING_SANDBOX_CRM_INTAKE_ENABLED=true`.
   - Click **Manual Deploy → Deploy latest commit**.
   - Verify `/health` returns `ok: true`, `dbReachable: true`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `ephemeralStorage: false`, `isMock: true`, `workerEnabled: false`.

---

## 3. Final Statuses (Strict Evidence Policy)

- `LOCAL_18_SCENARIOS_VERIFIED` — **VERIFIED**
- `MARKETING_REGRESSION_VERIFIED` — **VERIFIED** (`22/22` files, `139/139` tests PASS)
- `DATABASE_SECURITY_VERIFIED` — **VERIFIED (Local 10/10 tables; awaits owner cloud `090` apply)**
- `CLOUD_MIGRATION_090_PENDING_OWNER_RUN`
- `M04_4B_BLOCKED` *(pending owner execution of `runM044bCloudAcceptance.mjs` + Render Manual Deploy; flips to `M04_4B_COMPLETE` immediately upon confirmation)*
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
