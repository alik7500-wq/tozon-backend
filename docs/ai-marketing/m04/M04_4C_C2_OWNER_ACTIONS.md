# M04.4C Phase C2 — Owner Actions Guide (Subscription & Test Instant Form)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Target Page:** `TOZON PLAZA` (`1353508414520413`) | **Target App:** `TOZON AI Marketing` (`1693612795557994`)

---

## Step 1: Run Safe Dry-Run Subscription Check (Zero POST, Strictly Read-Only)

```powershell
cd D:\tozon-crm-marketing\server
node scripts/runM044cSubscribePage.mjs
```
- Enter your `SYSTEM_USER` token and `META_LEAD_ADS_APP_SECRET` (input hidden).
- Confirm output shows `"status": "DRY_RUN_READY"`, `"postExecuted": false`, `"pageId": "1353508414520413"`, and `"plannedRequest.subscribed_fields": "leadgen"`.

---

## Step 2: Execute Controlled Subscription (ONLY After Reviewing Step 1 Output)

```powershell
cd D:\tozon-crm-marketing\server
node scripts/runM044cSubscribePage.mjs --execute --i-confirm-dry-run-passed
```
- Sends **1** `POST /v27.0/1353508414520413/subscribed_apps` (`subscribed_fields=leadgen`) using the in-memory exchanged Page Access Token and immediately verifies via `GET`.
- Expected output: `"status": "SUBSCRIBED_AND_VERIFIED"`, `"appSubscribed": true`, `"leadgenSubscribed": true`, `"subscribedFields": ["leadgen"]`.

---

## Step 3: Create Test Instant Form (`TOZON PLAZA — CRM Integration Test`) — Do NOT Launch Ads

1. Open **Meta Business Suite / Ads Manager → All Tools → Instant Forms** (select Page **TOZON PLAZA**, `1353508414520413`).
2. Click **Create Form → New Form**.
3. **Form Name:** `TOZON PLAZA — CRM Integration Test`
4. **Questions (Fields):**
   - Prefill fields: **Full name** (Имя клиента), **Phone number** (Номер телефона)
   - Custom multiple-choice / short-answer questions:
     - **Количество комнат** (1 / 2 / 3 / 4+)
     - **Предпочтительный первоначальный взнос** (0% / 5% / 15% / 30% / 50% / 100%)
     - **Удобный способ связи** (Звонок / WhatsApp / Telegram)
5. **Privacy Policy & Consent (Meta Mandatory Requirement):**
   - Provide a valid public **Privacy Policy URL** (required by Meta before publishing an Instant Form) and consent text stating that contact details will be used by TOZON PLAZA sales managers to respond to the apartment inquiry.
6. **Publish** the Instant Form (**do NOT create or launch any ad campaign**, $0 spend).
7. Re-run read-only preflight to confirm both subscription & form visibility:
   ```powershell
   node scripts/runM044cPreflight.mjs --page-id=1353508414520413
   ```
   Expected: `C1_READY_FOR_C2_C3` with the new `formId` listed in `[4/5] leadgen_forms`.
