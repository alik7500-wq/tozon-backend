-- =============================================================================
-- M05.4.1C (HOTFIX 1) — PRODUCTION FINANCIAL BASELINE SNAPSHOT (READ-ONLY, ZERO PII)
-- Target: Production CRM (yeslzrrcwgcqfxhgbrqk) ONLY
-- Uses verified hierarchy: deals -> units -> floors -> sections -> buildings -> projects
-- and exact accountingScope.js financial contours (CONTOUR_AB vs CONTOUR_VG).
-- =============================================================================

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5000ms';
SET LOCAL lock_timeout = '1000ms';

WITH
cutoffs AS (
  SELECT
    (NOW() AT TIME ZONE 'UTC') AS snapshot_utc,
    COALESCE((SELECT MAX(id) FROM public.deals), 0)::BIGINT AS max_deal_id,
    COALESCE((SELECT MAX(id) FROM public.payments), 0)::BIGINT AS max_payment_id,
    COALESCE((SELECT MAX(id) FROM public.deal_payment_schedules), 0)::BIGINT AS max_schedule_id
),
deals_agg AS (
  SELECT
    p.id AS project_id,
    p.code AS project_code,
    CASE
      WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
      ELSE 'CONTOUR_AB'
    END AS contour_code,
    COUNT(DISTINCT d.id) FILTER (WHERE d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL)::INT AS active_deals_cnt,
    COALESCE(SUM(COALESCE(d.final_price_minor, 0)) FILTER (WHERE d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL), 0)::BIGINT AS active_contract_value_minor,
    COUNT(DISTINCT d.id) FILTER (WHERE d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL AND COALESCE(d.barter_amount_minor, 0) > 0)::INT AS barter_deals_cnt,
    COALESCE(SUM(COALESCE(d.barter_amount_minor, 0)) FILTER (WHERE d.status NOT IN ('CANCELLED', 'TERMINATED') AND d.cancelled_at IS NULL), 0)::BIGINT AS barter_amount_minor
  FROM public.projects p
  JOIN public.buildings b ON b.project_id = p.id
  JOIN public.sections sec ON sec.building_id = b.id
  JOIN public.floors fl ON fl.section_id = sec.id
  JOIN public.units u ON u.floor_id = fl.id
  JOIN public.deals d ON d.unit_id = u.id
  CROSS JOIN cutoffs c
  WHERE p.archived_at IS NULL
    AND d.id <= c.max_deal_id
    AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
    AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
  GROUP BY p.id, p.code, 3
),
payments_agg AS (
  SELECT
    p.id AS project_id,
    CASE
      WHEN pay.cash_desk_id::TEXT = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2'
        OR p.id = 4
        OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ')
      THEN 'CONTOUR_VG'
      ELSE 'CONTOUR_AB'
    END AS contour_code,
    COUNT(DISTINCT pay.id) FILTER (
      WHERE COALESCE(pay.status, 'ACTIVE') <> 'VOIDED'
        AND pay.voided_at IS NULL
        AND pay.transfer_id IS NULL
        AND pay.conversion_id IS NULL
        AND COALESCE(pay.operation_type, 'STANDARD') <> 'INTERNAL_CASH_TRANSFER'
    )::INT AS active_pko_cnt,
    COALESCE(SUM(COALESCE(pay.amount_minor, 0)) FILTER (
      WHERE COALESCE(pay.status, 'ACTIVE') <> 'VOIDED'
        AND pay.voided_at IS NULL
        AND pay.transfer_id IS NULL
        AND pay.conversion_id IS NULL
        AND COALESCE(pay.operation_type, 'STANDARD') <> 'INTERNAL_CASH_TRANSFER'
    ), 0)::BIGINT AS cash_collected_minor
  FROM public.projects p
  JOIN public.buildings b ON b.project_id = p.id
  JOIN public.sections sec ON sec.building_id = b.id
  JOIN public.floors fl ON fl.section_id = sec.id
  JOIN public.units u ON u.floor_id = fl.id
  JOIN public.deals d ON d.unit_id = u.id
  JOIN public.payments pay ON pay.deal_id = d.id
  CROSS JOIN cutoffs c
  WHERE p.archived_at IS NULL
    AND pay.id <= c.max_payment_id
    AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
    AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
  GROUP BY p.id, 2
),
schedules_agg AS (
  SELECT
    p.id AS project_id,
    CASE
      WHEN p.id = 4 OR UPPER(COALESCE(b.code, '')) IN ('V', 'G', 'В', 'Г', 'VG', 'ВГ') THEN 'CONTOUR_VG'
      ELSE 'CONTOUR_AB'
    END AS contour_code,
    COALESCE(SUM(GREATEST(COALESCE(s.amount_minor, 0) - COALESCE(s.paid_amount_minor, 0), 0)), 0)::BIGINT AS receivables_minor,
    COALESCE(SUM(CASE
      WHEN s.due_date::DATE < CURRENT_DATE
      THEN GREATEST(COALESCE(s.amount_minor, 0) - COALESCE(s.paid_amount_minor, 0), 0)
      ELSE 0
    END), 0)::BIGINT AS overdue_minor
  FROM public.projects p
  JOIN public.buildings b ON b.project_id = p.id
  JOIN public.sections sec ON sec.building_id = b.id
  JOIN public.floors fl ON fl.section_id = sec.id
  JOIN public.units u ON u.floor_id = fl.id
  JOIN public.deals d ON d.unit_id = u.id
  JOIN public.deal_payment_schedules s ON s.deal_id = d.id
  CROSS JOIN cutoffs c
  WHERE p.archived_at IS NULL
    AND d.status NOT IN ('CANCELLED', 'TERMINATED')
    AND d.cancelled_at IS NULL
    AND s.id <= c.max_schedule_id
    AND LOWER(COALESCE(p.code, '')) NOT LIKE '%poputki%'
    AND LOWER(COALESCE(p.name, '')) NOT LIKE '%poputki%'
  GROUP BY p.id, 2
)
SELECT
  c.snapshot_utc,
  c.max_deal_id,
  c.max_payment_id,
  c.max_schedule_id,
  da.project_id,
  da.project_code,
  da.contour_code,
  da.active_deals_cnt,
  da.active_contract_value_minor,
  da.barter_deals_cnt,
  da.barter_amount_minor,
  COALESCE(pa.active_pko_cnt, 0) AS active_pko_cnt,
  COALESCE(pa.cash_collected_minor, 0) AS cash_collected_minor,
  COALESCE(sa.receivables_minor, 0) AS receivables_minor,
  COALESCE(sa.overdue_minor, 0) AS overdue_minor
FROM deals_agg da
CROSS JOIN cutoffs c
LEFT JOIN payments_agg pa ON pa.project_id = da.project_id AND pa.contour_code = da.contour_code
LEFT JOIN schedules_agg sa ON sa.project_id = da.project_id AND sa.contour_code = da.contour_code
ORDER BY da.project_id, da.contour_code;

COMMIT;
