-- M05.4.3 (R01) — Financial Data Quality Remediation for marketing_readonly views (Sandbox Tested ONLY)
-- IMPORTANT: DO NOT execute in Production (yeslzrrcwgcqfxhgbrqk) without explicit Owner approval.
-- Remediates:
--   DQ-01: Excludes CANCELLED / VOIDED schedule rows from v_receivables_and_schedules.
--   R02:   Separates SIGNED vs RESERVED deals in v_receivables_and_schedules (excludes RESERVED from binding receivables).
--   DQ-07: Fixes contracted_area_m2_x100 in v_barter_and_compensation_status using FILTER (WHERE d.id IS NOT NULL).
-- Does NOT expand tozon_marketing_readonly privileges and does NOT modify public.* tables.

BEGIN;

-- 1. Remediated v_receivables_and_schedules (excludes CANCELLED/VOIDED schedule rows & non-signed RESERVED deals)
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
  AND UPPER(COALESCE(d.status, '')) NOT IN ('CANCELLED', 'TERMINATED', 'DRAFT', 'RESERVED')
  AND d.cancelled_at IS NULL
  AND UPPER(COALESCE(sch.status, '')) NOT IN ('CANCELLED', 'VOIDED')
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

-- 2. Remediated v_barter_and_compensation_status (DQ-07: contracted_area_m2_x100 deduplicated per unit, SIGNED only)
CREATE OR REPLACE VIEW marketing_readonly.v_barter_and_compensation_status AS
WITH unit_contract_agg AS (
  SELECT
    ap.organization_id,
    p.id AS project_id,
    u.id AS unit_id,
    COALESCE(u.area_m2_x100, 0)::BIGINT AS unit_area_m2_x100,
    COUNT(DISTINCT d.id) FILTER (WHERE COALESCE(d.barter_amount_minor, 0) > 0)::INT AS barter_deals_count,
    COALESCE(SUM(COALESCE(d.barter_amount_minor, 0)), 0)::BIGINT AS contract_barter_minor,
    BOOL_OR(d.id IS NOT NULL) AS has_signed_contract
  FROM marketing_readonly.allowed_projects ap
  JOIN public.projects p ON p.id = ap.project_id
  JOIN public.buildings b ON b.project_id = p.id
  JOIN public.sections sec ON sec.building_id = b.id
  JOIN public.floors fl ON fl.section_id = sec.id
  JOIN public.units u ON u.floor_id = fl.id
  LEFT JOIN public.deals d
    ON d.unit_id = u.id
   AND UPPER(COALESCE(d.status, '')) NOT IN ('CANCELLED', 'TERMINATED', 'DRAFT', 'RESERVED')
   AND d.cancelled_at IS NULL
  WHERE ap.is_active = TRUE
    AND p.archived_at IS NULL
    AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
    AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
  GROUP BY ap.organization_id, p.id, u.id, u.area_m2_x100
)
SELECT
  organization_id,
  project_id,
  COALESCE(SUM(barter_deals_count), 0)::INT AS barter_deals_count,
  COALESCE(SUM(contract_barter_minor), 0)::BIGINT AS contract_barter_minor,
  COALESCE(SUM(unit_area_m2_x100) FILTER (WHERE has_signed_contract), 0)::BIGINT AS contracted_area_m2_x100,
  'UNVERIFIED_MISSING_BARTER_REALIZATION_LEDGER'::TEXT AS barter_realization_status,
  'UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED'::TEXT AS resettlement_compensation_status
FROM unit_contract_agg
GROUP BY organization_id, project_id;

-- Re-assert strict least-privilege grants (NO privilege expansion)
REVOKE ALL ON marketing_readonly.v_receivables_and_schedules, marketing_readonly.v_barter_and_compensation_status FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON marketing_readonly.v_receivables_and_schedules, marketing_readonly.v_barter_and_compensation_status FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON marketing_readonly.v_receivables_and_schedules, marketing_readonly.v_barter_and_compensation_status FROM authenticated;
  END IF;
END $$;

GRANT SELECT ON
  marketing_readonly.v_receivables_and_schedules,
  marketing_readonly.v_barter_and_compensation_status
TO tozon_marketing_readonly;

COMMIT;
