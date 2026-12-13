# M04.3.3 — Cloud Persistent Storage Final Acceptance Report (CLOSED)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Render Service:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Supabase Sandbox Project:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`, `eu-central-1`, organization `TOZON AI Marketing`)  
**Control SHAs:**
- Backend deployed on Render (`feat/ai-marketing`): `5d742772c71fdfc4bdfbbd3f551f011faabb6ebd`
- Frontend (`feat/ai-marketing`): `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Complete Cloud & Automated Evidence Matrix (10/10 PASS)

| # | Acceptance Check | Environment | Result | Confirmed Evidence |
|---|---|---|---|---|
| 1 | Backend version on Render & live `/health` | **Live Render Cloud** | **PASS** | `GET /health` → `HTTP 200`: `ok: true`, `dbReachable: true`, `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`, `ephemeralStorage: false`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `apiVersion: "v27.0"`, `dbHost: "aws-1-eu-central-1.pooler.supabase.com"`, `dbPort: 6543`. |
| 2 | 6 `mkt_*` tables, RLS, FORCE RLS & privilege revocation | **Live Cloud Supabase (`sxhbruwgjaeoritzpmkh`) + Local** | **PASS** | Owner SQL check confirmed all 6 `mkt_*` tables have `RLS = true`, `FORCE RLS = true`, and `anon_sel = false`, `auth_sel = false`, `pub_sel = false`. Organizational isolation confirmed (CRM Supabase MCP cannot see `sxhbruwgjaeoritzpmkh`). |
| 3 | Signed synthetic POST Webhook to live Render | **Live Meta Developers → Render Cloud** | **PASS** | 1st Meta Developers test delivery → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` (`QUARANTINED` due to synthetic Meta test Page ID — expected) → `HTTP 200`. Live negative gates also verified: no signature → `401`, invalid signature → `403`. |
| 4 | Persistence in Cloud PostgreSQL (`sxhbruwgjaeoritzpmkh`) | **Live Cloud Supabase** | **PASS** | Owner SQL `SELECT COUNT(*) FROM public.mkt_lead_ingest_queue` confirmed `total_records = 1` (test event preserved untouched in queue). |
| 5 | Repeat identical event & zero duplication in Cloud | **Live Meta Developers → Render → Supabase** | **PASS** | 2nd Meta Developers test delivery → `LEAD_EVENT_DUPLICATE`, `duplicates = 1`, `HTTP 200`, `total_records` remained `1`. |
| 6 | Persistence & deduplication after controlled Render Restart | **Live Render Restart → Meta → Supabase** | **PASS** | After Render restart: `SANDBOX_DB_CONNECTED`, `/health` `200 ok=true, dbReachable=true`. 3rd identical Meta test delivery → `LEAD_EVENT_DUPLICATE`, `duplicates = 1`, `enqueued = 0`, `total_records = 1`. |
| 7 | Attempt log, Recovery Checkpoints, retry, DLQ & replay | **Isolated PostgreSQL (PGlite)** | **PASS** | `m04_3_persistentStorageAndRecovery.test.js` #4, #5, #7, #8 PASS (`mkt_lead_processing_attempts`, `mkt_lead_recovery_checkpoints`, stale lease recovery, retry→DLQ→replay). |
| 8 | Cross-project RBAC isolation | **Live Render + Isolated Postgres** | **PASS** | Live Render `GET /api/marketing/lead-ads/dlq` unauthenticated → `403 MARKETING_LEADS_FORBIDDEN`. Test #9 verified Project-3 user sees `0` Project-4 DLQ events and receives `403 MARKETING_LEADS_PROJECT_FORBIDDEN` on cross-project replay. |
| 9 | Zero secrets & zero PII in logs / responses | **Automated Suite + Render Logs** | **PASS** | Structured JSON logs contain only IDs/statuses; zero secrets, DB passwords, tokens, URIs, or PII in logs or HTTP responses. |
| 10 | Full Marketing Regression & Sandbox DB Guard | **Automated Suite** | **PASS** | **20/20 files, 131/131 tests PASS**, `0` Production DB connections, `m03_4_sandboxDbGuard.test.js` **4/4 PASS**. |

---

## 2. Isolation & Safety Confirmation

- `main`, Production TOZON CRM, Production Supabase (`yeslzrrcwgcqfxhgbrqk`), Instagram Direct, and `POPUTKI.ONLINE` untouched.
- `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.
- Test event in `public.mkt_lead_ingest_queue` preserved intact (not deleted).
- Zero paid services purchased; zero real Meta leads fetched.

---

## 3. Final Closure Statuses

- `SANDBOX_DATABASE_CONNECTED` — **VERIFIED**
- `CLOUD_PERSISTENCE_VERIFIED` — **VERIFIED**
- `CLOUD_DEDUPLICATION_VERIFIED` — **VERIFIED**
- `RESTART_RECOVERY_VERIFIED` — **VERIFIED**
- `DATABASE_SECURITY_VERIFIED` — **VERIFIED** *(в пределах выполненных проверок)*
- `MARKETING_REGRESSION_VERIFIED` — **VERIFIED**
- **`M04_3_COMPLETE`**
- **`M04_4_HANDOFF_READY`**
- **`PRODUCTION_BLOCKED`**
