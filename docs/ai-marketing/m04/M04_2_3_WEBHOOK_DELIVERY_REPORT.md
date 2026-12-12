# M04.2.3 — Meta Webhook Delivery Verification Report

**Date:** 2026-12-13 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Public Sandbox Endpoint:** `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen`  
**Previous Deployed SHA:** `d2778a98448e4d54f1974ea595b1e80aef97e271`  
**Mode:** `MOCK` (`MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`)

---

## 1. Root Cause: Missing Log Entry for Meta Test Event (`03:25:55 Asia/Dushanbe`)

1. **Meta Callback URL & Subscription:** Confirmed verified by Meta (`Page → leadgen`, Graph API `v27.0`). Meta Developers reported successful delivery of the test `leadgen` event at `2026-12-13 03:25:55` (Asia/Dushanbe).
2. **Why Render Application Logs showed no entry:** On deployed commit `d2778a98448e4d54f1974ea595b1e80aef97e271`, `leadAds.router.js` and `leadWebhook.service.js` contained **zero stdout logging statements**. Incoming `POST /api/marketing/webhooks/meta-leadgen` requests were signature-checked, enqueued/quarantined in `InMemoryLeadQueueRepository`, and acknowledged with `200 OK` silently.
3. **Additional sandbox note:** Because `tozon-marketing-webhook-sandbox` runs on Render Free (`512 MiB` RAM) with `InMemoryLeadQueueRepository` (`EPHEMERAL_IN_MEMORY_SANDBOX`) and `Auto-Deploy: Off`, in-memory queue state resets on container restart/spin-down, and structured logs will appear in Render Application Logs immediately after redeploying this commit.

---

## 2. Implemented Structured Zero-PII Webhook Logging

Added injectable structured JSON logging (stdout, one JSON object per line) across:

- `src/modules/marketing/leadAds/leadAds.router.js`
- `src/modules/marketing/leadAds/leadWebhook.service.js`
- `src/modules/marketing/leadAds/webhookSandboxServer.js`

### Emitted Events

| Event | Source | Key Fields Logged |
|---|---|---|
| `WEBHOOK_RECEIVED` | `leadAds.router.js` | `ts`, `request_id`, `method`, `path`, `content_length`, `has_signature` |
| `WEBHOOK_SIGNATURE_VERIFIED` | `leadWebhook.service.js` | `ts`, `request_id`, `signature_verified: true` |
| `WEBHOOK_SIGNATURE_REJECTED` | `leadWebhook.service.js` | `ts`, `request_id`, `signature_verified: false`, `reason` |
| `LEAD_EVENT_ENQUEUED` | `leadWebhook.service.js` | `ts`, `request_id`, `leadgen_id`, `page_id`, `form_id`, `project_id`, `queue_status`, `signature_verified: true` |
| `LEAD_EVENT_DUPLICATE` | `leadWebhook.service.js` | `ts`, `request_id`, `leadgen_id`, `page_id`, `form_id`, `signature_verified: true` |
| `WEBHOOK_RESPONSE_SENT` | `leadAds.router.js` | `ts`, `request_id`, `method`, `http_status`, `received`, `enqueued`, `duplicates`, `quarantined`, `ignored`, `error_code` |

### Privacy & Secret Protection Guarantees

- **NEVER logged:** `META_LEAD_ADS_APP_SECRET`, `META_LEAD_ADS_VERIFY_TOKEN`, `X-Hub-Signature-256` header value, raw `req.body`, phone numbers, emails, buyer names, or any PII.
- Verified automatically by `m04_1_webhookHttpIntegration.test.js`: asserts all 6 event types are emitted with `ts` + `request_id` and that serialized log output contains zero occurrences of secret/token/signature strings.

---

## 3. Verification & Regression Results

### Local End-to-End Webhook + Deduplication + Logging Tests
- `POST /api/marketing/webhooks/meta-leadgen` with valid HMAC-SHA256 signature → `200 OK`, emits `WEBHOOK_RECEIVED`, `WEBHOOK_SIGNATURE_VERIFIED`, `LEAD_EVENT_ENQUEUED`, `WEBHOOK_RESPONSE_SENT`.
- Repeat `POST` with identical `leadgen_id` → `200 OK`, deduplicated (`duplicates: 1`, `enqueued: 0`), emits `LEAD_EVENT_DUPLICATE`.
- Missing signature → `401`, emits `WEBHOOK_SIGNATURE_REJECTED` + `WEBHOOK_RESPONSE_SENT` (`http_status: 401`).
- Invalid signature → `403`, emits `WEBHOOK_SIGNATURE_REJECTED` + `WEBHOOK_RESPONSE_SENT` (`http_status: 403`).

### Full Marketing & Sandbox DB Guard Regression
- Command: `npx vitest run src/modules/marketing/__tests__ src/modules/marketing/__tests__/sandboxDbSafetyGuard.test.js`
- Result: **19/19 test files PASS, 124/124 tests PASS** (`19.38s`).
- Production DB access: **0** (Sandbox DB Guard PASS).
- Live flags: `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`.
- Isolation: `main`, Production (Render/Vercel), Production Supabase DB, Instagram Direct, and `POPUTKI.ONLINE` untouched.

---

## 4. Next Action for Owner (Render Redeploy & Live Delivery Confirmation)

Because `Auto-Deploy` is intentionally **Off** on `tozon-marketing-webhook-sandbox`:

1. Open Render Dashboard → **`tozon-marketing-webhook-sandbox`** → **Manual Deploy** → **Deploy latest commit** (branch `feat/ai-marketing`).
2. Confirm `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` returns `ok: true`, `webhookEnabled: true`, `isMock: true`, `workerEnabled: false`, `apiVersion: "v27.0"`.
3. In **Meta Developers → Webhooks → Page → leadgen → Test**, send **two identical test events** back-to-back.
4. Open **Render → Logs** and verify the structured JSON sequence:
   - Event 1: `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` → `WEBHOOK_RESPONSE_SENT` (`http_status: 200`, `enqueued: 1` or `quarantined: 1`).
   - Event 2 (same `leadgen_id`): `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_DUPLICATE` → `WEBHOOK_RESPONSE_SENT` (`http_status: 200`, `duplicates: 1`).

---

## 5. Final Statuses

- `WEBHOOK_DELIVERY_BLOCKED` *(local HTTP/signature/dedup delivery verified; awaiting Render manual redeploy + 1 repeat Meta test event visible in Render Application Logs)*
- `WEBHOOK_SIGNATURE_VERIFIED`
- `WEBHOOK_LOGGING_READY`
- `LEAD_ENQUEUE_VERIFIED`
- `LEAD_DEDUPLICATION_VERIFIED`
- `M04_3_BLOCKED` *(awaits owner confirmation of visible Render logs after redeploy)*
- `PRODUCTION_BLOCKED`
