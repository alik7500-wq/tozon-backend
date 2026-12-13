# M04 → M05 Final Handoff (Marketing Finance, CPL / CAC / ROAS / ROI)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Prerequisite:** Completion of owner-authorized M04.4C Live Preflight (C1) and Single-Lead Controlled Live E2E (C2–C4) in Marketing Sandbox.

---

## 1. M04 Foundation Ready for M05 Analytics & Finance

1. **Ad Spend & Insights (M01–M02):** Live Read-Only Meta Marketing Adapter (`ads_read`, `act_1487124836940471`, `Asia/Dushanbe`).
2. **Durable Lead Queue & Recovery (M04.1–M04.3):** Cloud PostgreSQL Sandbox (`sxhbruwgjaeoritzpmkh`), 10 RLS/FORCE RLS tables, `UNIQUE(external_source, external_lead_id)`, restart recovery, DLQ, and persistent recovery checkpoints.
3. **Lead Processing, Deduplication & Manager Assignment (M04.4A–M04.4B):** RU/TG normalizer, Level-2 business dedup (`APPEND_REPEAT_TOUCHPOINT`, cross-project leads, `NEEDS_REVIEW`), atomic Round-Robin, configurable per-project SLA, and immutable `mkt_lead_touchpoints` (`first_*` and `last_*` campaign/adset/ad/form/page IDs).
4. **Deal Attribution Schema Ready (`088_mkt_deal_attributions.sql`):** Supports `FIRST_TOUCH` and `LAST_PAID_TOUCH` with cross-project origin integrity trigger (`trg_mkt_deal_attributions_check_origin`) and zero double-counting (`UNIQUE(deal_id, attribution_model)`).

---

## 2. M05 Scope Preview (Do NOT Start Until M04.4C Closes & Owner Approves)

- Link Sandbox/CRM deals & actual payments (read-only from CRM finance ledger, NEVER mutating existing CRM financial logic) to `mkt_deal_attributions`.
- Compute deterministic minor-unit financial KPIs per project, campaign, adset, ad, and manager:
  - **CPL** (Ad Spend / Verified Ad Leads)
  - **CAC** (Ad Spend / Won Deals)
  - **ROAS** (Attributed Contract Value & Collected Revenue / Ad Spend)
  - **ROI** ((Collected Revenue − Ad Spend) / Ad Spend)
- Unlock Marketing Dashboard sections: «Воронка продаж» (M04) and «Финансовая эффективность» (M05).
