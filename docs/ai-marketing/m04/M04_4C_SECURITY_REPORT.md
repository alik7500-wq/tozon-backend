# M04.4C — Phase C5 Security & Isolation Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, `sxhbruwgjaeoritzpmkh`, Render `tozon-marketing-webhook-sandbox`)

---

## 1. Security Controls Verified

| Control | Verification | Status |
|---|---|---|
| RBAC & Cross-Project Isolation | Bindings, DLQ, replay, worker trigger, recovery sync, and sandbox leads enforce `marketing.leads.view` / `marketing.leads.manage` + `getAllowedMarketingProjectIds()` | **VERIFIED** |
| Database RLS & FORCE RLS | All 10 `mkt_*` tables in `sxhbruwgjaeoritzpmkh` and local Postgres have `RLS=true`, `FORCE RLS=true`, zero `PUBLIC`/`anon`/`authenticated` privileges, zero unsafe views/RPCs | **VERIFIED** |
| Zero Secrets & Zero PII in Logs | `scrubSecretsAndPii` redacts `EAA*` Meta tokens, App Secret, Verify Token, DB URIs/passwords, phones, emails; CLI scripts use zero-echo prompts | **VERIFIED** |
| Production DB Guard | `m03_4_sandboxDbGuard.test.js` 4/4 PASS + `assertSafeMarketingSandboxDbUrl` blocks `yeslzrrcwgcqfxhgbrqk` & `poputki` fail-closed | **VERIFIED** |
| Meta Least-Privilege Guard | `evaluateMetaPermissionScopes()` explicitly rejects `ads_management` & `business_management`; `LiveMetaLeadAdsProvider` is 100% `GET`-only | **VERIFIED** |
| Quarantine & Restart Durability | Unknown pages quarantined (`project_id = NULL`); restart durability confirmed on Render + Supabase and local PGlite | **VERIFIED** |
| Feature Flags Fail-Closed | `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false` | **VERIFIED** |

---

## 2. Isolation Confirmation

- Production CRM, `main`, Production Supabase (`yeslzrrcwgcqfxhgbrqk`), Instagram Direct, and `POPUTKI.ONLINE` untouched.
- Existing test records in `sxhbruwgjaeoritzpmkh` untouched; zero paid services or OpenAI live calls executed.
