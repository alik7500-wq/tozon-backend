-- M05.4.3 (R01) — Verification SQL for Migration 093 (STRICTLY READ-ONLY)
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5000ms';

WITH checks AS (
  SELECT 10 AS ord, 'NO_CANCELLED_SCHEDULE_ROWS' AS check_name,
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS status,
         'cancelled_rows_in_view=' || COUNT(*)::text AS details
  FROM marketing_readonly.v_receivables_and_schedules
  WHERE UPPER(COALESCE(schedule_status, '')) IN ('CANCELLED', 'VOIDED')

  UNION ALL
  SELECT 20, 'CONTRACTED_AREA_LE_TOTAL_AREA',
         CASE WHEN BOOL_AND(b.contracted_area_m2_x100 <= p.total_area) THEN 'PASS' ELSE 'FAIL' END,
         'projects_checked=' || COUNT(*)::text
  FROM marketing_readonly.v_barter_and_compensation_status b
  JOIN (
    SELECT project_id, SUM(total_area_m2_x100)::BIGINT AS total_area
    FROM marketing_readonly.v_projects_and_contours
    GROUP BY project_id
  ) p ON p.project_id = b.project_id

  UNION ALL
  SELECT 30, 'NO_PRIVILEGE_EXPANSION_PUBLIC_TABLES',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'public_tables_accessible=' || COUNT(*)::text
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND has_table_privilege('tozon_marketing_readonly', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')

  UNION ALL
  SELECT 40, 'SELECT_ONLY_6_VIEWS',
         CASE WHEN (
           SELECT COUNT(*) FROM pg_class c
           WHERE c.relnamespace = 'marketing_readonly'::regnamespace AND c.relkind = 'v'
             AND has_table_privilege('tozon_marketing_readonly', c.oid, 'SELECT')
             AND NOT has_table_privilege('tozon_marketing_readonly', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
         ) = 6 THEN 'PASS' ELSE 'FAIL' END,
         'select_only_views=6/6'
)
SELECT check_name, status, details FROM checks ORDER BY ord;

COMMIT;
