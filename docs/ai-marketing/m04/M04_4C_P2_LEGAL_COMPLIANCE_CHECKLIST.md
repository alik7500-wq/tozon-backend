# M04.4C-P2 — Legal Compliance Checklist & Technical Debt Register

**Date of Verification:** 2026-12-15 (Asia/Dushanbe)  
**Legal Status:** Draft Candidate Ready for Owner & Legal Counsel Approval (`LEGAL_OWNER_APPROVAL_PENDING`)

---

## 1. Official Sources Checked (15.12.2026)

1. **Закон Республики Таджикистан «О защите персональных данных» № 1537 от 3 августа 2018 года** (принят Маджлиси намояндагон 08.06.2018, одобрен Маджлиси милли 02.08.2018, подписан 03.08.2018) — согласие субъекта, права субъекта (доступ, исправление, блокирование, уничтожение), обязанности оператора по защите данных.
2. **Meta Platform Terms (Section 4 — Privacy Policy & User Data Deletion):** https://developers.facebook.com/terms/
3. **Meta Business Help Center — About Lead Ads & Privacy Policy URL (active public HTTPS HTML, not PDF):** https://www.facebook.com/business/help/1565576753715239
4. **Meta for Developers — Data Deletion Instructions / Callback Documentation:** https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback

---

## 2. Compliance Matrix

| Requirement | Status | Notes |
|---|---|---|
| Accurate legal entity details (ЕГРЮЛ 15.07.2025, no founder PII/capital) | **PASS** | ООО «ТОЗОН» / ҶДММ «ТОЗОН», ИНН `630019325`, РЯМ `6310011648`, РМИ `U0160320195428`, `23.01.2019`. |
| Actual data categories only (no uncollected data claimed) | **PASS** | Section 4 reflects exact Lead Ads + CRM fields. |
| Clear separation of lead handling vs marketing mailings | **PASS** | Section 6 explicitly excludes unlimited marketing mailings. |
| Zero-PII OpenAI statement verified against code | **PASS** | Verified in `src/modules/marketing/aiTargeting/`: OpenAI receives only aggregated `CommercialFactCatalog`, zero lead/buyer PII. |
| Retention separation (12 months unconverted leads vs statutory contracts/accounting) | **PASS** | Section 12 defines exact start date (last recorded inquiry/interaction) and excludes contracts/accounting. |
| 30-day deletion & consent withdrawal procedure | **PASS** | Section 15 (phone `+992 92 770 16 13` + office postal address). |
| Literary Tajik equivalence (`Пардохти қисм ба қисм`, zero forbidden terms) | **PASS** | Verified by automated test #2 in `PrivacyPolicyPage.test.jsx`. |
| Professional legal counsel sign-off | **PENDING** | Owner & legal counsel review required before publication (`LEGAL_OWNER_APPROVAL_PENDING`). |

---

## 3. Technical Debt Registered (Per M04.4C-P2 §8)

- **`MKT-TD-05` — Automated Lead Retention Expiry & Subject Deletion/Anonymization Workflow:**
  - *Current state:* Deletion/anonymization requests (within 30 calendar days) and 12-month unconverted-lead retention expiry are currently administrative/manual procedures (no automated purge job or self-service anonymization endpoint exists yet in `leadQueue.repository.js` / `sandboxCrmIntake.service.js`).
  - *Required before Production rollout:* Implement audited admin-only `anonymizeLeadSubject(phoneE164)` endpoint and scheduled 12-month retention review report (never mass-deleting contract/accounting records).
