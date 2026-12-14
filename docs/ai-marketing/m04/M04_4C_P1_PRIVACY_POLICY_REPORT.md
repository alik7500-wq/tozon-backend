# M04.4C-P1 — TOZON PLAZA Privacy Policy Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\client` & `D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Purpose:** Public bilingual (RU / TG) Privacy Policy page `/privacy-policy` required to publish Meta Instant Form `TOZON PLAZA — CRM Integration Test` and future Meta Lead Ads campaigns.

---

## 1. Preliminary Audit Results

1. **Existing Privacy Policy:** None existed in either `client` or `server` repositories (no duplicate created).
2. **Existing Public Routes & Hosting Architecture:**
   - `client/src/App.jsx` already uses a standalone zero-auth bypass for `/buyer` before `<AuthProvider>` and `<QueryClientProvider>`.
   - `client/vercel.json` rewrites all paths (`/(.*)`) to `/index.html`, returning HTTP 200 over HTTPS.
   - `client/scripts/buyer-static-entry.js` generates static `dist/<slug>/index.html` entrypoints for Render/Vercel static hosting — extended to also generate `dist/privacy-policy/index.html`.
3. **Legal Entity Details:** Official company legal name, INN, office address, privacy email, phone, and retention periods are NOT stored in the codebase and were **NOT fabricated** — every missing field is explicitly marked `[ТРЕБУЕТСЯ ПОДТВЕРЖДЕНИЕ ВЛАДЕЛЬЦА]` / `[ТАСДИҚИ МОЛИК ТАЛАБ КАРДА МЕШАВАД]`.

---

## 2. Implemented Changes

### Frontend (`D:\tozon-crm-marketing\client`, branch `feat/ai-marketing`)
- `src/features/legal/privacyPolicyContent.js` — complete 16-section RU & literary TG («Сиёсати махфият») policy content reflecting actual data collected, Zero-PII AI principle, effective/updated dates, and explicit owner-confirmation placeholders.
- `src/features/legal/PrivacyPolicyPage.jsx` — standalone responsive TOZON-branded public page with `Русский — RU` / `Тоҷикӣ — TG` switcher, anchor TOC (`#section-1`..`#section-16`), zero CRM API calls, zero internal CRM links, zero secrets.
- `src/App.jsx` — mounted `/privacy-policy` BEFORE `<AuthProvider>` / `<QueryClientProvider>` (100% independent of CRM API/DB and employee auth) plus fallback public `<Route path="/privacy-policy" ... />`.
- `scripts/buyer-static-entry.js` — emits `dist/privacy-policy/index.html` during build.
- `src/features/marketing/__tests__/PrivacyPolicyPage.test.jsx` — automated tests verifying zero-auth access, zero `fetch` calls, 16 RU sections, 16 TG sections, TOC links, language switcher, and zero secrets/internal links.

### Documentation (`D:\tozon-crm-marketing\server\docs\ai-marketing\m04\`)
- `TOZON_PRIVACY_POLICY_RU.md`
- `TOZON_PRIVACY_POLICY_TG.md`
- `M04_4C_P1_PRIVACY_POLICY_REPORT.md`
- `M04_4C_P1_DEPLOYMENT_PLAN.md`

---

## 3. Official Legal & Platform Sources Referenced

1. **Legislation of the Republic of Tajikistan:** Law of the Republic of Tajikistan No. 1537 «On Personal Data Protection» (adopted June 8, 2018; approved August 2, 2018; signed August 3, 2018) — covers consent, data subject rights (access, correction, blocking, destruction), and operator technical/organizational protection duties.
2. **Meta Platform Terms (Section 4 — Privacy Policy & User Data Deletion):** https://developers.facebook.com/terms/
3. **Meta Lead Ads Overview & Requirements (Active public HTTPS HTML Privacy Policy URL — no PDF):** https://www.facebook.com/business/help/1565576753715239
4. **Meta User Data Deletion Instructions / Callback Documentation:** https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback

> **Legal Disclaimer:** This document is a draft prepared for owner legal review and approval (`LEGAL_OWNER_APPROVAL_PENDING`). It is NOT declared legally certified until reviewed and filled with official company details by the owner / legal counsel.

---

## 4. Missing Legal Information Required from Owner Before Publication

1. Official legal entity name (ООО / ЗАО / ҶДММ).
2. Tax ID (ИНН / РМА) and registration number.
3. Legal & physical office address in Khujand, Tajikistan.
4. Official public HTTPS domain where `/privacy-policy` will be hosted (e.g., `https://<your-tozon-domain>/privacy-policy`).
5. Retention period for unconverted leads (e.g., 12 or 24 months) and data deletion SLA (e.g., 10–30 calendar days).
6. Responsible person / department, official privacy email, contact phone, and postal address for user requests.

---

## 5. Verification & Regression Results

- Frontend Marketing + Privacy Policy tests (`vitest run --environment jsdom src/features/marketing`): **4/4 files, 9/9 tests PASS**.
- Frontend production build (`npm run build`): **PASS**, `dist/privacy-policy/index.html` generated.
- Backend Marketing + Sandbox DB Guard: **24/24 files, 147/147 tests PASS** (no backend code modified).
- Isolation: `main`, Production CRM, Production Supabase, Instagram Direct, `POPUTKI.ONLINE`, and Meta subscriptions untouched; zero POST requests to Meta.

---

## 6. Final Statuses

- `PRIVACY_POLICY_RU_READY` — **READY (Draft)**
- `PRIVACY_POLICY_TG_READY` — **READY (Draft)**
- `PUBLIC_ROUTE_VERIFIED` — **VERIFIED (Local Build & Automated Suite; awaits HTTPS deploy after owner approval)**
- `SECURITY_VERIFIED` — **VERIFIED**
- `MARKETING_REGRESSION_VERIFIED` — **VERIFIED** (Frontend `9/9` + build PASS, Backend `147/147` PASS)
- **`LEGAL_OWNER_APPROVAL_PENDING`**
- `DEPLOYMENT_READY` — **BLOCKED** *(awaits owner fill-in of legal entity fields & explicit publication approval)*
- **`PRODUCTION_BLOCKED`**
