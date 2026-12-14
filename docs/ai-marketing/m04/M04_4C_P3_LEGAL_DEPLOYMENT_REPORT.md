# M04.4C-P3 — TOZON Legal Public Deployment Preparation Report

**Date:** 2026-12-15 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\client` & `D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Previous Control SHAs:** Backend `b64ec685f4f4f3c3359b72d033f4e1fddc0eb9ba` / Frontend `1572f3e77b99488493f478fcaa275fb9a43c7793`

---

## 1. Isolated Static Project `tozon-legal`

Created at `D:\tozon-crm-marketing\client\tozon-legal\` (zero dependencies, zero CRM API, zero auth, zero Supabase, zero Meta tokens, zero OpenAI keys, zero customer PII, zero external trackers):

| Route | File | Purpose |
|---|---|---|
| `/` | `tozon-legal/index.html` | Главная страница юридических документов ООО «ТОЗОН» (RU / TG) |
| `/privacy-policy` | `tozon-legal/privacy-policy/index.html` | Полная 16-раздельная Политика конфиденциальности ООО «ТОЗОН» / «Сиёсати махфият» (RU / TG, generated via `scripts/build-tozon-legal.mjs` from single source of truth) |
| `/data-deletion` | `tozon-legal/data-deletion/index.html` | Порядок удаления персональных данных и отзыва согласия (RU / TG — ready for Meta User Data Deletion Instructions URL) |
| Assets & Config | `tozon-legal/styles.css`, `tozon-legal/legal.js`, `tozon-legal/vercel.json` | Responsive TOZON UI, `?lang=ru|tg` switcher, clean URLs, security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) |

---

## 2. Commercial Hosting & Cost Verification (Vercel vs Cloudflare Pages)

| Provider / Plan | Commercial Use Allowed? | Monthly Cost | Proposed Public URLs | Notes |
|---|---|---|---|---|
| **Vercel Hobby (Free)** | **NO** (strictly personal / non-commercial per Vercel ToS) | `$0` | — | **Not recommended** for commercial real-estate Meta Ads legal pages |
| **Vercel Pro** | **YES** | **`$20 / month / seat`** | `https://tozon-legal.vercel.app/privacy-policy` & `/data-deletion` (or custom domain) | Use ONLY if owner already subscribes to Vercel Pro or approves `$20/mo` |
| **Cloudflare Pages (Free)** *(Recommended $0 Commercial Option)* | **YES** (explicitly permitted for business & commercial sites, unlimited static bandwidth) | **`$0 / month`** | `https://tozon-legal.pages.dev/privacy-policy` & `/data-deletion` (or custom domain) | Zero cost, commercial-compliant, global HTTPS CDN, Root Directory: `tozon-legal` |

- **No paid services purchased.** No DNS changes or public deploy executed.

---

## 3. Date-Dependent Test Fix (`marketingRouter.test.js`)

- **Root Cause:** `marketingRouter.test.js` queried `?period=last_7d` against fixed mock fixture dates (`2026-12-08`..`2026-12-09`); when wall-clock crossed midnight into `2026-12-15`, `last_7d` rolled past the fixture dates.
- **Fix:** Pinned `vi.useFakeTimers({ toFake: ['Date'] })` + `vi.setSystemTime(new Date('2026-12-10T12:00:00+05:00'))` inside that test with `vi.useRealTimers()` in `finally`. **Zero business logic modified.**

---

## 4. Regression & Build Results

- **Backend Marketing + Sandbox DB Guard:** **24/24 files, 147/147 tests PASS**, `0` Production DB connections (`m03_4_sandboxDbGuard.test.js` 4/4 PASS).
- **Frontend Marketing + Privacy Policy + `tozon-legal` Static Suite:** **5/5 files, 13/13 tests PASS**.
- **Frontend Production Build (no deploy):** **PASS**.

---

## 5. Public Deployment & Post-Deploy Verification Plan (After Owner Legal Approval)

1. Owner reviews & approves full texts of `TOZON_PRIVACY_POLICY_FINAL_RU.md`, `TOZON_PRIVACY_POLICY_FINAL_TG.md`, and `META_INSTANT_FORM_TEXTS_RU_TG.md`.
2. Owner selects hosting option (Cloudflare Pages Free `$0/mo` commercial-compliant OR Vercel Pro `$20/mo/seat`) and confirms effective date (and optional corporate email if ready).
3. Update effective date, regenerate `tozon-legal/privacy-policy/index.html`, and deploy Root Directory `tozon-legal` ONLY (zero CRM code deployed).
4. Post-deploy verification checklist:
   - `GET https://<public-host>/` → `HTTP 200` over HTTPS
   - `GET https://<public-host>/privacy-policy` → `HTTP 200`, desktop + mobile responsive, `RU` / `TG` toggle works, zero network errors
   - `GET https://<public-host>/data-deletion` → `HTTP 200`, phone `+992 92 770 16 13` & office address visible
   - Open link directly from Meta Instant Form preview (`TOZON PLAZA — CRM Integration Test`) in Facebook & Instagram mobile in-app browsers.

---

## 6. Final Statuses (All 10)

- **`LEGAL_DOCUMENTS_OWNER_REVIEW_READY`**
- **`ISOLATED_LEGAL_PROJECT_READY`**
- **`VERCEL_COMMERCIAL_HOSTING_VERIFIED`** *(Vercel Hobby non-commercial; Vercel Pro `$20/mo/seat`; Cloudflare Pages Free `$0/mo` commercial-compliant)*
- **`DATE_DEPENDENT_TEST_FIXED`**
- **`MARKETING_REGRESSION_VERIFIED`** *(Backend `147/147` PASS, Frontend `13/13` + Build PASS, Sandbox DB Guard `4/4` PASS)*
- **`PUBLIC_DEPLOYMENT_READY`** *(awaiting owner text approval & hosting choice)*
- **`LEGAL_OWNER_APPROVAL_PENDING`**
- **`PUBLIC_DEPLOYMENT_APPROVAL_PENDING`**
- **`LIVE_META_BLOCKED`**
- **`PRODUCTION_BLOCKED`**
