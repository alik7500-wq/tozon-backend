# M04.4C-P1 — Safe Publication & Deployment Plan (`/privacy-policy`)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Proposed Public URL:** `https://<CONFIRMED_TOZON_HTTPS_DOMAIN>/privacy-policy`  
**Language Deep Links:** `/privacy-policy?lang=ru` and `/privacy-policy?lang=tg`

---

## 1. Safe Hosting Options (Zero Impact on Production CRM)

### Option A (Fastest & Zero Cost — Isolated Vercel Preview / Dedicated Public Alias)
- Deploy `tozon-client` branch `feat/ai-marketing` (or a dedicated static public site) on Vercel HTTPS.
- Because `/privacy-policy` executes BEFORE `<AuthProvider>` and `<QueryClientProvider>` and makes **zero API/DB calls**, it works identically even without any backend connection and cannot affect employee CRM sessions.

### Option B (Official Production Domain — After Owner Legal Sign-Off)
- Once the owner fills in the 6 missing legal fields in `privacyPolicyContent.js` and approves cherry-picking ONLY the 4 legal-page files (`privacyPolicyContent.js`, `PrivacyPolicyPage.jsx`, `App.jsx` public route, `buyer-static-entry.js`) into `main`, Vercel automatically serves `https://<official-domain>/privacy-policy` with HTTP 200 over HTTPS.

---

## 2. Pre-Publication Checklist (Owner Required)

1. Review `TOZON_PRIVACY_POLICY_RU.md` and `TOZON_PRIVACY_POLICY_TG.md` with legal counsel.
2. Provide the 6 official legal details (legal entity name, INN, address, retention period, deletion SLA, privacy email/phone).
3. Approve replacing placeholders in `privacyPolicyContent.js` and confirm target HTTPS domain.
4. Approve publication (no Production Deploy will be executed without explicit owner permission).

---

## 3. Post-Publication Verification (Before Meta Instant Form)

1. Open `https://<domain>/privacy-policy` in an incognito browser (desktop + mobile) and confirm HTTP `200`, zero redirects to `/login`, zero console/network errors, and working `RU` / `TG` switcher.
2. Paste `https://<domain>/privacy-policy` into:
   - Meta Instant Form `TOZON PLAZA — CRM Integration Test` → Privacy Policy URL;
   - Meta App Dashboard (`1693612795557994`) → Settings → Basic → Privacy Policy URL & User Data Deletion Instructions URL (`https://<domain>/privacy-policy#section-14`).
