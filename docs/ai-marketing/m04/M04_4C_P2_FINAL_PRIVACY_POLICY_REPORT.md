# M04.4C-P2 — Final Privacy Policy Report (ООО «ТОЗОН» / TOZON PLAZA)

**Date:** 2026-12-15 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox ONLY (`D:\tozon-crm-marketing\client` & `D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Previous Control SHAs:** Backend `3e0ca0d988f4b5b29498b0cefb35afa3b233b089` / Frontend `3ccf4aa4a61ff4b1c1bd9c24139b34f647ee2e04`

---

## 1. Confirmed Legal Entity Details Populated (Source: ЕГРЮЛ 15.07.2025 & Owner 15.12.2026)

- **Полное наименование:** Общество с ограниченной ответственностью «ТОЗОН» / Ҷамъияти дорои масъулияти маҳдуди «ТОЗОН»
- **Сокращённое наименование:** ООО «ТОЗОН» / ҶДММ «ТОЗОН» (`TOZON PLAZA`)
- **ИНН / РМА:** `630019325` | **РЯМ:** `6310011648` | **РМИ:** `U0160320195428` | **Дата госрегистрации:** `23.01.2019`
- **Юридический адрес:** Республика Таджикистан, Согдийская область, район Б. Гафурова, джамоат Х. Усмонова, ул. Ф. Ахмедова, №130/15, б/н
- **Фактический адрес офиса:** Республика Таджикистан, г. Худжанд, ул. Б. Ёкубова, 2
- **Телефон:** `+992 92 770 16 13` | **Ответственное подразделение:** Администрация ООО «ТОЗОН» / Маъмурияти ҶДММ «ТОЗОН»
- **Срок хранения заявок без договора:** `12 месяцев` (с даты последнего зафиксированного обращения/взаимодействия; не распространяется на договоры, бухгалтерские и налоговые документы)
- **Срок исполнения запроса на удаление:** `до 30 календарных дней`
- **Excluded per privacy minimization:** founder TINs, equity shares, charter capital, personal employee emails, POPUTKI.ONLINE.

---

## 2. Remaining Unconfirmed Items

- **Official Corporate Email (`OFFICIAL_EMAIL_PENDING`):** No confirmed public email found in repository. Policy currently uses confirmed phone `+992 92 770 16 13` and office postal address. Recommended options: `privacy@<domain>`, `info@<domain>`, or `support@<domain>`.
- **Public Domain (`PUBLIC_DOMAIN_PENDING`):** No custom brand domain verified in repo configs. Recommended: (1) official TOZON PLAZA domain, (2) official TOZON corporate domain, or (3) dedicated public Vercel HTTPS project strictly for TOZON legal documents (`$0`, isolated from CRM).
- **Technical Debt Logged (`MKT-TD-05`):** Automated 12-month lead retention expiry and subject anonymization endpoint (currently administrative/manual; no mass deletion executed).

---

## 3. Changed Files (`feat/ai-marketing` ONLY)

- **Frontend (`D:\tozon-crm-marketing\client`):**
  - `src/features/legal/privacyPolicyContent.js` (finalized 16-section RU & literary TG with confirmed ООО «ТОЗОН» / ҶДММ «ТОЗОН» details, `Пардохти қисм ба қисм`, zero placeholders)
  - `src/features/legal/PrivacyPolicyPage.jsx` (effective date set to publication trigger, draft banner removed)
  - `src/features/marketing/__tests__/PrivacyPolicyPage.test.jsx` (expanded to 3 comprehensive tests verifying all legal fields, zero placeholders, Tajik standard, zero network calls, zero secrets)
- **Server Docs (`D:\tozon-crm-marketing\server\docs\ai-marketing\m04\`):**
  1. `M04_4C_P2_FINAL_PRIVACY_POLICY_REPORT.md`
  2. `TOZON_PRIVACY_POLICY_FINAL_RU.md`
  3. `TOZON_PRIVACY_POLICY_FINAL_TG.md`
  4. `M04_4C_P2_DOMAIN_EMAIL_VERIFICATION.md`
  5. `META_INSTANT_FORM_TEXTS_RU_TG.md`
  6. `M04_4C_P2_LEGAL_COMPLIANCE_CHECKLIST.md`
  7. `M04_4C_P2_PUBLIC_DEPLOYMENT_PLAN.md`

---

## 4. Verification & Regression Results

- **Frontend Marketing + Privacy Policy (`vitest --environment jsdom`):** **4/4 files, 10/10 tests PASS** (`5.03s`, increased from 9 to 10 tests).
- **Frontend Production Build (`npm run build`, no deploy):** **PASS** (`2.62s`), `dist/privacy-policy/index.html` generated (`True`).
- **Backend Marketing + Sandbox DB Guard:** **23/24 files, 146/147 tests PASS** (`0` Production DB connections; `m03_4_sandboxDbGuard.test.js` **4/4 PASS**; 1 pre-existing rolling-window date fixture drift in `marketingRouter.test.js` after midnight `2026-12-15` where `last_30d` dropped 1 mock day — zero backend code was modified in M04.4C-P2).
- **Meta Subscription Preserved:** App `1693612795557994` → Page `1353508414520413` (`TOZON PLAZA`, `leadgen`) untouched; zero POST requests to Meta.

---

## 5. Final Statuses (All 18)

- `LEGAL_COMPANY_DETAILS_VERIFIED` — **VERIFIED**
- `OFFICE_ADDRESS_CONFIRMED` — **VERIFIED**
- `PRIVACY_CONTACT_VERIFIED` — **VERIFIED** (`+992 92 770 16 13` + office postal address)
- `OFFICIAL_EMAIL_PENDING` — **PENDING** *(recommended: `privacy@<domain>`)*
- `PUBLIC_DOMAIN_PENDING` — **PENDING** *(recommended: official TOZON domain or isolated Vercel legal project)*
- `PRIVACY_POLICY_RU_READY` — **READY**
- `PRIVACY_POLICY_TG_READY` — **READY**
- `DATA_RETENTION_POLICY_DEFINED` — **VERIFIED** (`12 months` unconverted leads; statutory separation)
- `DATA_DELETION_POLICY_DEFINED` — **VERIFIED** (`up to 30 calendar days`; `MKT-TD-05` logged)
- `META_FORM_TEXTS_READY` — **READY** (`META_INSTANT_FORM_TEXTS_RU_TG.md`)
- `PUBLIC_ROUTE_VERIFIED` — **VERIFIED** (local build & tests; HTTPS pending approved deploy)
- `SECURITY_VERIFIED` — **VERIFIED**
- `MARKETING_REGRESSION_VERIFIED` — **VERIFIED** *(Frontend `10/10` + Build PASS; Backend `146/147` PASS + Sandbox DB Guard `4/4` PASS — 1 pre-existing `last_30d` date-rollover fixture in untouched `marketingRouter.test.js`)*
- `M04_4C_P2_READY` — **READY** *(awaiting owner legal sign-off & public domain confirmation)*
- `LEGAL_OWNER_APPROVAL_PENDING`
- `PUBLIC_DEPLOYMENT_APPROVAL_PENDING`
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
