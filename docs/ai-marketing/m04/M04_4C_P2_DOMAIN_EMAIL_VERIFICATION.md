# M04.4C-P2 — Domain & Official Corporate Email Verification Report

**Date:** 2026-12-15 (Asia/Dushanbe)  
**Scope:** Read-only audit of `D:\tozon-crm-marketing` (client & server), Vercel/Render config, and public routing.

---

## 1. Official Corporate Email Audit (`OFFICIAL_EMAIL_PENDING`)

- **Found in codebase:** ONLY internal seed/legacy test emails (`admin@tozon.crm`, `manager1@tozon.tj`) — NOT confirmed public corporate contact addresses.
- **Excluded per policy:** state registry emails, `POPUTKI.ONLINE` emails, personal employee emails, and fabricated addresses.
- **Current policy channels:** confirmed phone **`+992 92 770 16 13`** and confirmed office postal address **`Республика Таджикистан, г. Худжанд, ул. Б. Ёкубова, 2`** (Администрация ООО «ТОЗОН»).
- **Sufficiency check:**
  - **Tajikistan Law No. 1537:** Written postal address + official phone are valid legal channels for subject requests.
  - **Meta Platform Terms / Lead Ads:** A public HTTPS Privacy Policy page with clear contact & data-deletion instructions (Section 15) satisfies Meta's Lead Ads Privacy Policy URL requirement. Adding a corporate email later is strongly recommended for convenience and faster user deletion handling, but does **not** block creating the test Instant Form once `/privacy-policy` is live on HTTPS.
- **Recommended corporate email options (once official domain is confirmed):**
  1. `privacy@<домен>` *(recommended for dedicated GDPR/privacy & Meta compliance)*
  2. `info@<домен>`
  3. `support@<домен>`

---

## 2. Public Domain & HTTPS Routing Audit (`PUBLIC_DOMAIN_PENDING`)

- **Found in codebase:**
  - `tozon-backend.onrender.com` — Production CRM Backend API (not a public brand frontend).
  - `tozon-marketing-webhook-sandbox.onrender.com` — Isolated Marketing Sandbox Webhook service.
  - `client/vercel.json` — SPA rewrite (`/(.*) -> /index.html`) + `scripts/buyer-static-entry.js` emitting `dist/privacy-policy/index.html`.
- **No custom public brand domain** (`tozonplaza.tj` / `tozon.tj`) is verified in repository configs yet.
- **Recommended URL priority (NEVER `POPUTKI.ONLINE`):**
  1. **Priority 1:** Official public TOZON PLAZA domain (`https://<tozon-plaza-domain>/privacy-policy`) if owned by ООО «ТОЗОН».
  2. **Priority 2:** Official corporate TOZON domain (`https://<tozon-domain>/privacy-policy`).
  3. **Priority 3 ($0, Zero CRM Impact):** Dedicated standalone public Vercel project strictly for TOZON legal documents (e.g., `https://tozon-plaza-legal.vercel.app/privacy-policy`), completely isolated from Production CRM.
