-- M05.4.1A / M05.4.1B / M05.4.1C-HOTFIX1 — Secure Production Read-Only Analytical Layer & Dedicated Role
-- IMPORTANT: DO NOT execute in Production (yeslzrrcwgcqfxhgbrqk) without explicit Owner approval.
-- Verified Production hierarchy: deals.unit_id -> units.floor_id -> floors.section_id -> sections.building_id -> buildings.project_id -> projects.id
-- Verified Financial Contours (accountingScope.js): CONTOUR_VG = (cash_desk_id = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2' OR project_id = 4 OR building code V/G/В/Г); CONTOUR_AB = all other active commercial contours.

BEGIN;

-- 1. Dedicated least-privilege role (password MUST be set separately by Owner via interactive ALTER ROLE)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tozon_marketing_readonly') THEN
    CREATE ROLE tozon_marketing_readonly
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS
      NOINHERIT
      CONNECTION LIMIT 5;
  END IF;
END $$;

-- Defense-in-depth session defaults (write protection is enforced by actual SQL privileges, NOT by this setting alone)
ALTER ROLE tozon_marketing_readonly SET default_transaction_read_only = on;
ALTER ROLE tozon_marketing_readonly SET statement_timeout = '5000ms';
ALTER ROLE tozon_marketing_readonly SET lock_timeout = '1000ms';
ALTER ROLE tozon_marketing_readonly SET search_path = marketing_readonly, pg_catalog;

-- Explicitly revoke any access to public schema objects & functions (zero direct access to CRM source tables)
REVOKE CREATE ON SCHEMA public FROM tozon_marketing_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM tozon_marketing_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM tozon_marketing_readonly;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM tozon_marketing_readonly;

-- 2. Isolated analytical schema
CREATE SCHEMA IF NOT EXISTS marketing_readonly;

REVOKE ALL ON SCHEMA marketing_readonly FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA marketing_readonly FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA marketing_readonly FROM authenticated;
  END IF;
END $$;

GRANT USAGE ON SCHEMA marketing_readonly TO tozon_marketing_readonly;

-- 3. Explicit project allowlist table (enforces strict project isolation inside every view; never writable by readonly role)
CREATE TABLE IF NOT EXISTS marketing_readonly.allowed_projects (
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT PRIMARY KEY,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE marketing_readonly.allowed_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketing_readonly.allowed_projects FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE marketing_readonly.allowed_projects FROM PUBLIC;
REVOKE ALL ON TABLE marketing_readonly.allowed_projects FROM tozon_marketing_readonly;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE marketing_readonly.allowed_projects FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE marketing_readonly.allowed_projects FROM authenticated;
  END IF;
END $$;

-- 4. Analytical Views (ZERO PII, definer-owned curated views; tozon_marketing_readonly has ZERO grants on public.*)

-- View 1: Projects, Buildings & Financial Contours (AB vs VG isolation via normalized hierarchy)
CREATE OR REPLACE VIEW marketing_readonly.v_projects_and_contours AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  p.code AS project_code,
  p.currency AS project_currency,
  b.id AS building_id,
  b.code AS building_code,
  CASE
    WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END AS contour_code,
  COUNT(DISTINCT u.id)::INT AS units_count,
  COALESCE(SUM(COALESCE(u.area_m2_x100, 0)), 0)::BIGINT AS total_area_m2_x100
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
LEFT JOIN public.buildings b ON b.project_id = p.id
LEFT JOIN public.sections sec ON sec.building_id = b.id
LEFT JOIN public.floors fl ON fl.section_id = sec.id
LEFT JOIN public.units u ON u.floor_id = fl.id
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY ap.organization_id, p.id, p.code, p.currency, b.id, b.code;

-- View 2: Commercial Deals Summary (Directions 1, 5, 8 — Active/Completed vs Cancelled/Terminated, Barter separated)
CREATE OR REPLACE VIEW marketing_readonly.v_commercial_deals_summary AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  CASE
    WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END AS contour_code,
  d.status AS deal_status,
  d.payment_type,
  d.currency,
  (d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL) AS is_active_commercial,
  COUNT(DISTINCT d.id)::INT AS deals_count,
  COALESCE(SUM(COALESCE(d.base_price_minor, 0)), 0)::BIGINT AS sum_base_price_minor,
  COALESCE(SUM(COALESCE(d.discount_minor, 0)), 0)::BIGINT AS sum_discount_minor,
  COALESCE(SUM(COALESCE(d.final_price_minor, 0)), 0)::BIGINT AS sum_final_price_minor,
  COALESCE(SUM(COALESCE(d.down_payment_minor, 0)), 0)::BIGINT AS sum_down_payment_minor,
  COALESCE(SUM(COALESCE(d.barter_amount_minor, 0)), 0)::BIGINT AS sum_barter_amount_minor,
  COALESCE(SUM(COALESCE(d.refund_amount_minor, 0)), 0)::BIGINT AS sum_refund_amount_minor,
  COALESCE(SUM(COALESCE(d.retained_amount_minor, 0)), 0)::BIGINT AS sum_retained_amount_minor
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
JOIN public.buildings b ON b.project_id = p.id
JOIN public.sections sec ON sec.building_id = b.id
JOIN public.floors fl ON fl.section_id = sec.id
JOIN public.units u ON u.floor_id = fl.id
JOIN public.deals d ON d.unit_id = u.id
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY
  ap.organization_id,
  p.id,
  CASE
    WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END,
  d.status,
  d.payment_type,
  d.currency,
  (d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL);

-- View 3: Actual Cash Collected Summary (Directions 2, 8, 9 — Excludes VOIDED, internal cash_transfers, and conversions)
CREATE OR REPLACE VIEW marketing_readonly.v_cash_collected_summary AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  CASE
    WHEN pay.cash_desk_id::TEXT = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2'
      OR p.id = 4
      OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ')
    THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END AS contour_code,
  pay.method AS payment_method,
  d.currency AS deal_currency,
  COUNT(DISTINCT pay.id)::INT AS active_payments_count,
  COALESCE(SUM(CASE
    WHEN COALESCE(pay.status, 'ACTIVE') <> 'VOIDED'
      AND pay.voided_at IS NULL
      AND pay.transfer_id IS NULL
      AND pay.conversion_id IS NULL
      AND COALESCE(pay.operation_type, 'STANDARD') <> 'INTERNAL_CASH_TRANSFER'
    THEN COALESCE(pay.amount_minor, 0)
    ELSE 0
  END), 0)::BIGINT AS cash_collected_minor,
  COALESCE(SUM(CASE
    WHEN COALESCE(pay.status, 'ACTIVE') = 'VOIDED' OR pay.voided_at IS NOT NULL
    THEN COALESCE(pay.amount_minor, 0)
    ELSE 0
  END), 0)::BIGINT AS voided_payments_minor,
  COALESCE(SUM(CASE
    WHEN pay.transfer_id IS NOT NULL OR COALESCE(pay.operation_type, 'STANDARD') = 'INTERNAL_CASH_TRANSFER'
    THEN COALESCE(pay.amount_minor, 0)
    ELSE 0
  END), 0)::BIGINT AS excluded_internal_transfer_minor,
  MIN(pay.exchange_rate) AS min_historical_fx_rate,
  MAX(pay.exchange_rate) AS max_historical_fx_rate
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
JOIN public.buildings b ON b.project_id = p.id
JOIN public.sections sec ON sec.building_id = b.id
JOIN public.floors fl ON fl.section_id = sec.id
JOIN public.units u ON u.floor_id = fl.id
JOIN public.deals d ON d.unit_id = u.id
JOIN public.payments pay ON pay.deal_id = d.id
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY
  ap.organization_id,
  p.id,
  CASE
    WHEN pay.cash_desk_id::TEXT = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2'
      OR p.id = 4
      OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ')
    THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END,
  pay.method,
  d.currency;

-- View 4: Payment Schedules, Receivables & Overdue Debt (Directions 3, 4, 8)
CREATE OR REPLACE VIEW marketing_readonly.v_receivables_and_schedules AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  CASE
    WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END AS contour_code,
  sch.status AS schedule_status,
  d.currency,
  COUNT(DISTINCT sch.id)::INT AS schedule_items_count,
  COALESCE(SUM(COALESCE(sch.amount_minor, 0)), 0)::BIGINT AS sum_planned_minor,
  COALESCE(SUM(COALESCE(sch.paid_amount_minor, 0)), 0)::BIGINT AS sum_paid_minor,
  COALESCE(SUM(GREATEST(COALESCE(sch.amount_minor, 0) - COALESCE(sch.paid_amount_minor, 0), 0)), 0)::BIGINT AS sum_receivables_minor,
  COALESCE(SUM(CASE
    WHEN sch.due_date::DATE < CURRENT_DATE
    THEN GREATEST(COALESCE(sch.amount_minor, 0) - COALESCE(sch.paid_amount_minor, 0), 0)
    ELSE 0
  END), 0)::BIGINT AS sum_overdue_minor
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
JOIN public.buildings b ON b.project_id = p.id
JOIN public.sections sec ON sec.building_id = b.id
JOIN public.floors fl ON fl.section_id = sec.id
JOIN public.units u ON u.floor_id = fl.id
JOIN public.deals d ON d.unit_id = u.id
JOIN public.deal_payment_schedules sch ON sch.deal_id = d.id
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND d.status NOT IN ('CANCELLED', 'TERMINATED')
  AND d.cancelled_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY
  ap.organization_id,
  p.id,
  CASE
    WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
    ELSE 'CONTOUR_AB'
  END,
  sch.status,
  d.currency;

-- View 5: Barter, Compensation & Area Status (Directions 5, 6, 7 — explicit UNVERIFIED markers where schema is missing)
CREATE OR REPLACE VIEW marketing_readonly.v_barter_and_compensation_status AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  COUNT(DISTINCT d.id) FILTER (WHERE COALESCE(d.barter_amount_minor, 0) > 0)::INT AS barter_deals_count,
  COALESCE(SUM(COALESCE(d.barter_amount_minor, 0)), 0)::BIGINT AS contract_barter_minor,
  COALESCE(SUM(COALESCE(u.area_m2_x100, 0)), 0)::BIGINT AS contracted_area_m2_x100,
  'UNVERIFIED_MISSING_BARTER_REALIZATION_LEDGER'::TEXT AS barter_realization_status,
  'UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED'::TEXT AS resettlement_compensation_status
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
JOIN public.buildings b ON b.project_id = p.id
JOIN public.sections sec ON sec.building_id = b.id
JOIN public.floors fl ON fl.section_id = sec.id
JOIN public.units u ON u.floor_id = fl.id
LEFT JOIN public.deals d
  ON d.unit_id = u.id
 AND d.status NOT IN ('CANCELLED', 'TERMINATED')
 AND d.cancelled_at IS NULL
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY ap.organization_id, p.id;

-- View 6: FX & Marketing Attribution Summary (Directions 9, 10, 11 — Paid vs Organic separated, ROI strictly N/A)
CREATE OR REPLACE VIEW marketing_readonly.v_fx_and_attribution_summary AS
SELECT
  ap.organization_id,
  p.id AS project_id,
  COALESCE(NULLIF(TRIM(d.sales_source), ''), 'UNKNOWN') AS sales_source,
  CASE
    WHEN UPPER(COALESCE(d.sales_source, '')) IN ('META_LEAD_ADS', 'FACEBOOK_LEAD_ADS', 'INSTAGRAM_LEAD_ADS', 'INSTAGRAM', 'FACEBOOK', 'META')
      THEN 'PAID_META'
    WHEN UPPER(COALESCE(d.sales_source, '')) IN ('DIRECT', 'WALK_IN', 'PHONE', 'REFERRAL', 'ORGANIC', 'WEBSITE', 'WHATSAPP', 'TELEGRAM')
      THEN 'ORGANIC_OR_DIRECT'
    ELSE 'UNATTRIBUTED'
  END AS attribution_channel_group,
  d.currency,
  COUNT(DISTINCT d.id)::INT AS active_deals_count,
  COALESCE(SUM(COALESCE(d.final_price_minor, 0)), 0)::BIGINT AS sum_attributed_contract_minor,
  'N/A_MISSING_VERIFIED_COST_DATA'::TEXT AS roi_status
FROM marketing_readonly.allowed_projects ap
JOIN public.projects p ON p.id = ap.project_id
JOIN public.buildings b ON b.project_id = p.id
JOIN public.sections sec ON sec.building_id = b.id
JOIN public.floors fl ON fl.section_id = sec.id
JOIN public.units u ON u.floor_id = fl.id
JOIN public.deals d ON d.unit_id = u.id
WHERE ap.is_active = TRUE
  AND p.archived_at IS NULL
  AND d.status NOT IN ('CANCELLED', 'TERMINATED')
  AND d.cancelled_at IS NULL
  AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
  AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
GROUP BY
  ap.organization_id,
  p.id,
  COALESCE(NULLIF(TRIM(d.sales_source), ''), 'UNKNOWN'),
  CASE
    WHEN UPPER(COALESCE(d.sales_source, '')) IN ('META_LEAD_ADS', 'FACEBOOK_LEAD_ADS', 'INSTAGRAM_LEAD_ADS', 'INSTAGRAM', 'FACEBOOK', 'META')
      THEN 'PAID_META'
    WHEN UPPER(COALESCE(d.sales_source, '')) IN ('DIRECT', 'WALK_IN', 'PHONE', 'REFERRAL', 'ORGANIC', 'WEBSITE', 'WHATSAPP', 'TELEGRAM')
      THEN 'ORGANIC_OR_DIRECT'
    ELSE 'UNATTRIBUTED'
  END,
  d.currency;

-- 5. Strict Least-Privilege Grants (SELECT ONLY on the 6 curated views; ZERO grants on public.* or allowed_projects)
REVOKE ALL ON ALL TABLES IN SCHEMA marketing_readonly FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA marketing_readonly FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA marketing_readonly FROM authenticated;
  END IF;
END $$;

GRANT SELECT ON
  marketing_readonly.v_projects_and_contours,
  marketing_readonly.v_commercial_deals_summary,
  marketing_readonly.v_cash_collected_summary,
  marketing_readonly.v_receivables_and_schedules,
  marketing_readonly.v_barter_and_compensation_status,
  marketing_readonly.v_fx_and_attribution_summary
TO tozon_marketing_readonly;

COMMIT;
