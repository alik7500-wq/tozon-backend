# M04.3.3 — Cloud Persistent Storage Final Acceptance Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Render Service:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Supabase Sandbox Project:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`, `eu-central-1`, organization `TOZON AI Marketing`)  
**Control SHAs:**
- Backend (`feat/ai-marketing`): `5d742772c71fdfc4bdfbbd3f551f011faabb6ebd`
- Frontend (`feat/ai-marketing`): `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Evidence Matrix (10 Mandatory Acceptance Checks)

| # | Check | Execution Environment | Result | Evidence |
|---|---|---|---|---|
| 1 | Backend version on Render & live `/health` | **Live Render Cloud** | **PASS** | `GET /health` → `HTTP 200`: `ok: true`, `dbReachable: true`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `ephemeralStorage: false`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `apiVersion: "v27.0"`, `dbHost: "aws-1-eu-central-1.pooler.supabase.com"`, `dbPort: 6543`. |
| 2 | 6 `mkt_*` tables, RLS, FORCE RLS & `anon`/`authenticated`/`PUBLIC` revocation | **Isolated Postgres + Owner Cloud Setup** | **PASS (Local) / Owner SQL Confirm** | Local PGlite test #9 verified `relrowsecurity=true`, `relforcerowsecurity=true`, `PUBLIC` privileges=`false` on all 6 tables. Organizational isolation confirmed: CRM Supabase MCP (`wvourzoicdvmeioqbipu`) cannot access `sxhbruwgjaeoritzpmkh`. Owner SQL verification query provided in §2. |
| 3 | Signed synthetic POST Webhook to live Render | **Blocked locally (secret isolated)** | **PENDING OWNER CLICK** | `META_LEAD_ADS_APP_SECRET` is intentionally NOT stored in Git or local `.env.marketing.local` (`HAS_LOCAL_APP_SECRET=False`). Live negative signature gates verified: missing sig → `401 WEBHOOK_SIGNATURE_MISSING`, invalid sig → `403 WEBHOOK_SIGNATURE_INVALID`. |
| 4 | Persistence of test event in Cloud PostgreSQL (`sxhbruwgjaeoritzpmkh`) | **Pending Item #3** | **PENDING OWNER CLICK** | Local file-backed Postgres restart persistence verified (`m04_3_persistentStorageAndRecovery.test.js` #1). Cloud row check awaits owner's Meta Test button click (§2). |
| 5 | Repeat identical event & zero duplication in Cloud PostgreSQL | **Pending Item #3** | **PENDING OWNER CLICK** | Local restart + 5x concurrent dedup verified (`m04_3_persistentStorageAndRecovery.test.js` #2, #3). Cloud dedup awaits 2nd Meta Test click (§2). |
| 6 | Persistence after controlled Render Sandbox restart | **Requires Owner Render Restart** | **PENDING OWNER RESTART** | Antigravity has no Render dashboard/API credentials. Exact 30-second Render Restart + 3rd Meta Test verification steps provided in §2. |
| 7 | Processing attempt log, Recovery Checkpoints, retry, DLQ & replay | **Isolated PostgreSQL (PGlite)** | **PASS** | `m04_3_persistentStorageAndRecovery.test.js` tests #4, #5, #7, #8 PASS (`mkt_lead_processing_attempts`, `mkt_lead_recovery_checkpoints`, stuck lease recovery, retry→DLQ→manual replay). |
| 8 | Cross-project RBAC isolation | **Live Render + Isolated Postgres** | **PASS** | Live Render `GET /api/marketing/lead-ads/dlq` unauthenticated → `403 MARKETING_LEADS_FORBIDDEN`. Test #9 verified Project-3 user sees `0` Project-4 DLQ events and receives `403 MARKETING_LEADS_PROJECT_FORBIDDEN` on cross-project replay. |
| 9 | Zero secrets & zero PII in logs / responses | **Automated Suite** | **PASS** | `m04_1_webhookHttpIntegration.test.js` & `m04_3_persistentStorageAndRecovery.test.js` #6, #10 confirm zero secrets, tokens, passwords, DB URIs, or raw PII in structured logs and error responses. |
| 10 | Full Marketing Regression & Sandbox DB Guard | **Automated Suite** | **PASS** | `npx vitest run --fileParallelism=false src/modules/marketing/__tests__` → **20/20 files, 131/131 tests PASS** (`39.05s`), `0` Production DB connections, `m03_4_sandboxDbGuard.test.js` **4/4 PASS**. |

---

## 2. Owner 60-Second Cloud Verification Procedure (No Secrets Exposed)

Because `META_LEAD_ADS_APP_SECRET`, `MARKETING_SANDBOX_DB_PASSWORD`, and Render Restart controls are strictly isolated from Antigravity, complete these 4 steps to confirm Items #3–#6 in Cloud:

1. **1st Synthetic Event (Cloud Persist):**
   - Open **Meta Developers → `TOZON AI Marketing` → Webhooks → `Page` → `leadgen` → Test** → click **Send to My Server**.
   - In **Render → `tozon-marketing-webhook-sandbox` → Logs**, confirm:
     `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` → `WEBHOOK_RESPONSE_SENT` (`http_status: 200`).
2. **2nd Identical Event (Cloud Dedup before restart):**
   - Click **Send to My Server** a second time.
   - In **Render Logs**, confirm: `LEAD_EVENT_DUPLICATE` (`duplicates: 1`, `http_status: 200`).
3. **Controlled Render Restart + 3rd Identical Event (Cloud Restart Durability):**
   - In **Render Dashboard → `tozon-marketing-webhook-sandbox`**, click **Manual Deploy → Restart** (or **Restart**).
   - Wait until `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` returns `ok: true, dbReachable: true`.
   - Click **Send to My Server** a **3rd time** in Meta Developers.
   - In **Render Logs**, confirm: **`LEAD_EVENT_DUPLICATE`** (`duplicates: 1`, `http_status: 200`) — proving the event survived Render container restart inside Supabase PostgreSQL!
4. **Supabase SQL Editor Check (`sxhbruwgjaeoritzpmkh`):**
   ```sql
   -- Confirm exactly 1 persisted synthetic row (no duplicates)
   SELECT external_lead_id, meta_page_id, status, received_at
   FROM public.mkt_lead_ingest_queue
   ORDER BY received_at DESC
   LIMIT 5;

   -- Confirm all 6 tables have RLS + FORCE RLS and zero anon/authenticated/PUBLIC privileges
   SELECT c.relname,
          c.relrowsecurity AS rls,
          c.relforcerowsecurity AS force_rls,
          has_table_privilege('anon', c.oid, 'SELECT') AS anon_sel,
          has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel,
          has_table_privilege('public', c.oid, 'SELECT') AS pub_sel
   FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname LIKE 'mkt_%'
   ORDER BY c.relname;
   ```

---

## 3. Isolation & Safety Confirmation

- `main`, Production TOZON CRM, Production Supabase (`yeslzrrcwgcqfxhgbrqk`), Instagram Direct, and `POPUTKI.ONLINE` were NOT modified.
- `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.
- No real Meta leads retrieved; no paid services purchased.

---

## 4. Final Statuses (Strict Evidence Policy)

- `SANDBOX_DATABASE_CONNECTED` — **VERIFIED** (live Render `/health` `200`, `dbReachable: true`, `dbPort: 6543`)
- `CLOUD_PERSISTENCE_VERIFIED` — **BLOCKED / PENDING** *(awaits owner's 1st Meta Developers Test click + SQL row check in §2)*
- `CLOUD_DEDUPLICATION_VERIFIED` — **BLOCKED / PENDING** *(awaits owner's 2nd Meta Developers Test click in §2)*
- `RESTART_RECOVERY_VERIFIED` — **BLOCKED / PENDING** *(local restart recovery PASS; awaits owner's Render Restart + 3rd Meta Test click in §2)*
- `DATABASE_SECURITY_VERIFIED` — **VERIFIED** *(live Render 401/403 gates + local 6-table RLS/FORCE RLS/REVOKE + fail-closed Production guard + org isolation)*
- `MARKETING_REGRESSION_VERIFIED` — **VERIFIED** *(20/20 files, 131/131 tests PASS, Sandbox DB Guard 4/4 PASS)*
- `M04_3_BLOCKED` *(pending 60-second owner cloud webhook + restart confirmation in §2; upon confirmation flips to `M04_3_COMPLETE`)*
- `M04_4_HANDOFF_BLOCKED` *(flips to `M04_4_HANDOFF_READY` immediately upon owner confirmation of §2)*
- `PRODUCTION_BLOCKED`
