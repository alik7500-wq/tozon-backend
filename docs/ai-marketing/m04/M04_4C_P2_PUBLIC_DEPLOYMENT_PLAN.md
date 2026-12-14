# M04.4C-P2 — Public Deployment Plan (`/privacy-policy`)

**Date:** 2026-12-15 (Asia/Dushanbe)  
**Status:** Prepared — **NO Production Deploy Executed** (`PUBLIC_DEPLOYMENT_APPROVAL_PENDING`, `PRODUCTION_BLOCKED`)

---

## 1. Hosting Priority & Isolation

1. **Priority 1:** Official public TOZON PLAZA HTTPS domain (`https://<tozon-plaza-domain>/privacy-policy`).
2. **Priority 2:** Official corporate TOZON HTTPS domain (`https://<tozon-domain>/privacy-policy`).
3. **Priority 3 ($0, Zero CRM Impact):** Standalone public Vercel project strictly for TOZON legal documents (e.g. `https://tozon-plaza-legal.vercel.app/privacy-policy`).
- **Strictly Forbidden:** `POPUTKI.ONLINE` domain, any unencrypted HTTP URL, any PDF link (Meta Lead Ads requires active public HTTPS HTML).

---

## 2. Why Deployment Has Zero Risk to Production CRM

- `/privacy-policy` is handled in `client/src/App.jsx` **before** `<AuthProvider>` and `<QueryClientProvider>`: zero employee auth cookies, zero CRM API calls, zero DB queries.
- `client/scripts/buyer-static-entry.js` generates `dist/privacy-policy/index.html`, and `client/vercel.json` rewrites `/(.*)` → `/index.html`, guaranteeing HTTP `200` on direct navigation and from Facebook/Instagram in-app browsers.
- Existing Meta `leadgen` subscription (`App 1693612795557994` → `Page 1353508414520413`) and Render Webhook (`tozon-marketing-webhook-sandbox`) are completely unaffected.

---

## 3. Exact Owner Steps Before & After Publication

1. **Legal Review & Approval:** Approve `TOZON_PRIVACY_POLICY_FINAL_RU.md`, `TOZON_PRIVACY_POLICY_FINAL_TG.md`, and `META_INSTANT_FORM_TEXTS_RU_TG.md`.
2. **Confirm Public Domain (and Optional Corporate Email):** Confirm target HTTPS domain (and optional `privacy@<domain>` if ready).
3. **Set Effective Date & Publish (Upon Owner Approval):** Update `effectiveDateRu` / `effectiveDateTg` in `privacyPolicyContent.js` to the publication date and deploy ONLY the approved public page.
4. **Post-Publish Verification:** Confirm `HTTP 200` over HTTPS in desktop & mobile incognito browsers, `RU`/`TG` toggle, zero `/login` redirects, zero network errors.
5. **Configure Meta:** Paste the live HTTPS URL into:
   - Meta Instant Form `TOZON PLAZA — CRM Integration Test` → Privacy Policy URL + texts from `META_INSTANT_FORM_TEXTS_RU_TG.md`;
   - Meta App Dashboard (`1693612795557994`) → Privacy Policy URL & User Data Deletion URL (`https://<domain>/privacy-policy#section-15`).
