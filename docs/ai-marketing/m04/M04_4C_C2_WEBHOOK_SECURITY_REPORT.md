# M04.4C Phase C2 — Webhook Security & Isolation Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Callback URL:** `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen`

---

## 1. Live Render HTTPS Verification Results

| Probe | HTTP Status | Response Code | Result |
|---|---|---|---|
| `GET /health` | `200` | `ok: true, dbReachable: true, sandboxCrmIntakeEnabled: true, isMock: true, workerEnabled: false, apiVersion: "v27.0"` | **PASS** |
| `GET /api/marketing/webhooks/meta-leadgen` (wrong `hub.verify_token`) | `403` | `WEBHOOK_VERIFY_TOKEN_MISMATCH` | **PASS** |
| `POST /api/marketing/webhooks/meta-leadgen` (missing `X-Hub-Signature-256`) | `401` | `WEBHOOK_SIGNATURE_MISSING` | **PASS** |
| `POST /api/marketing/webhooks/meta-leadgen` (invalid `X-Hub-Signature-256`) | `403` | `WEBHOOK_SIGNATURE_INVALID` | **PASS** |

---

## 2. Isolation & Secret Protection Verification

- **Instagram Direct Isolation:** Dedicated path `/api/marketing/webhooks/meta-leadgen` on standalone Render Sandbox service `tozon-marketing-webhook-sandbox`; Production CRM Instagram Direct Webhook untouched.
- **Database Isolation:** Connected strictly to Supabase Sandbox `sxhbruwgjaeoritzpmkh` (`10/10` `mkt_*` tables with `RLS=true`, `FORCE RLS=true`, zero `PUBLIC`/`anon`/`authenticated` access); `0` Production DB connections (`m03_4_sandboxDbGuard.test.js` 4/4 PASS).
- **Zero Secrets / Zero PII in Logs:** `runPageLeadgenSubscription`, `LiveMetaLeadAdsProvider`, `leadAds.router.js`, and `leadWebhook.service.js` never log tokens, App Secret, Verify Token, DB passwords, or raw buyer PII.
- **Status:** **`WEBHOOK_SECURITY_VERIFIED`**
