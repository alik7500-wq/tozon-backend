# M04.4B — Cloud Sandbox Acceptance Report (CLOSED — COMPLETE)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Supabase Sandbox:** `sxhbruwgjaeoritzpmkh` (`tozon-marketing-sandbox`, `eu-central-1`, org `TOZON AI Marketing`)  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Control SHAs:**
- Deployed Backend SHA (Render): `d84704e66e2b902ed3cad0f57217db9b70611d75`
- Frontend SHA: `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`

---

## 1. Confirmed Live Cloud E2E Acceptance Results

| Check | Environment | Result | Confirmed Factual Evidence |
|---|---|---|---|
| Render `/health` (`d84704e`) | **Live Render Cloud** | **PASS** | `HTTP 200`, `ok: true`, `dbReachable: true`, `sandboxCrmIntakeEnabled: true`, `workerEnabled: false`, `isMock: true`, `dbMode: PERSISTENT_POSTGRES_SANDBOX`, `ephemeralStorage: false`, `dbPort: 6543`. |
| Cloud Migration `090` & 10-Table RLS/FORCE RLS/REVOKE | **Live Cloud Supabase (`sxhbruwgjaeoritzpmkh`)** | **PASS** | All 10 `mkt_*` tables have `RLS=true`, `FORCE RLS=true`, zero `PUBLIC`/`anon`/`authenticated` privileges. |
| Signed Synthetic Webhooks + Deduplication | **Live Render → Supabase** | **PASS** | `enqueuedTotal = 12`, `duplicateCheck = true`, `completed_queue = 12`, `quarantined_preserved = 1` (original Meta test event preserved untouched). |
| Sandbox CRM Lead Creation & Business Dedup | **Live Cloud Supabase** | **PASS** | `sandbox_leads_created = 11` (`12` events − `1` `APPEND_REPEAT_TOUCHPOINT`), `needs_review_leads = 1`, `touchpoints_recorded = 12`. All 4 actions confirmed: `CREATE_CONTACT_AND_LEAD`, `APPEND_REPEAT_TOUCHPOINT`, `CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT`, `NEEDS_REVIEW`. |
| Round-Robin Manager Assignment (Project 101) | **Live Cloud Supabase** | **PASS** | `SYNTH_P1_M1 = 4`, `SYNTH_P1_M2 = 3`, `SYNTH_P1_M3 = 3`, `SYNTH_P1_OFF = 0`. Exact arithmetic: `9` normal leads (`3–3–3`) + `1` `NEEDS_REVIEW` lead (`10th` lead in Project 101 → `+1` to `SYNTH_P1_M1` = **`4–3–3`**). Repeat inquiry did NOT create a new assignment and preserved original manager. |
| Full Local Regression & Sandbox DB Guard | **Automated Suite** | **PASS** | `22/22` files, `139/139` tests PASS, `0` Production DB connections. |

---

## 2. Isolation & Remaining Constraints

- `main`, Production TOZON CRM, Production Supabase (`yeslzrrcwgcqfxhgbrqk`), Instagram Direct, and `POPUTKI.ONLINE` untouched.
- `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.
- Permanent background worker remains OFF; zero real Meta leads fetched; zero paid OpenAI calls; zero paid services added.

---

## 3. Final Closure Statuses

- **`CLOUD_SANDBOX_CRM_VERIFIED`**
- **`CLOUD_LEAD_PROCESSING_VERIFIED`**
- **`CLOUD_MANAGER_ASSIGNMENT_VERIFIED`**
- **`CLOUD_BUSINESS_DEDUPLICATION_VERIFIED`**
- **`CLOUD_PROJECT_ISOLATION_VERIFIED`**
- **`M04_4B_COMPLETE`**
- **`M04_4C_HANDOFF_READY`**
- **`LIVE_META_BLOCKED`**
- **`PRODUCTION_BLOCKED`**
