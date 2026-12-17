-- =============================================================================
-- M05.4.1B / M05.4.1C-HOTFIX1 — PRODUCTION DEPLOYMENT PRE-FLIGHT (READ-ONLY, ZERO PII)
-- Target: Production CRM (yeslzrrcwgcqfxhgbrqk) ONLY
-- Checks all 8 source tables & 46 required columns (units -> floors -> sections -> buildings -> projects + payments.cash_desk_id).
-- Does NOT read any financial rows, buyer PII, or secrets.
-- =============================================================================

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5000ms';
SET LOCAL lock_timeout = '1000ms';

WITH
required_columns(tbl, col_name, allowed_udts) AS (
  VALUES
    ('projects', 'id', 'int2,int4,int8'),
    ('projects', 'code', 'text,varchar,bpchar'),
    ('projects', 'name', 'text,varchar,bpchar'),
    ('projects', 'currency', 'text,varchar,bpchar'),
    ('projects', 'archived_at', 'timestamptz,timestamp,text'),
    ('buildings', 'id', 'int2,int4,int8'),
    ('buildings', 'project_id', 'int2,int4,int8'),
    ('buildings', 'code', 'text,varchar,bpchar'),
    ('sections', 'id', 'int2,int4,int8'),
    ('sections', 'building_id', 'int2,int4,int8'),
    ('floors', 'id', 'int2,int4,int8'),
    ('floors', 'section_id', 'int2,int4,int8'),
    ('units', 'id', 'int2,int4,int8'),
    ('units', 'floor_id', 'int2,int4,int8'),
    ('units', 'area_m2_x100', 'int2,int4,int8,numeric'),
    ('deals', 'id', 'int2,int4,int8'),
    ('deals', 'unit_id', 'int2,int4,int8'),
    ('deals', 'status', 'text,varchar,bpchar'),
    ('deals', 'payment_type', 'text,varchar,bpchar'),
    ('deals', 'currency', 'text,varchar,bpchar'),
    ('deals', 'base_price_minor', 'int4,int8,numeric'),
    ('deals', 'discount_minor', 'int4,int8,numeric'),
    ('deals', 'final_price_minor', 'int4,int8,numeric'),
    ('deals', 'down_payment_minor', 'int4,int8,numeric'),
    ('deals', 'barter_amount_minor', 'int4,int8,numeric'),
    ('deals', 'refund_amount_minor', 'int4,int8,numeric'),
    ('deals', 'retained_amount_minor', 'int4,int8,numeric'),
    ('deals', 'sales_source', 'text,varchar,bpchar'),
    ('deals', 'cancelled_at', 'timestamptz,timestamp,text'),
    ('deal_payment_schedules', 'id', 'int2,int4,int8'),
    ('deal_payment_schedules', 'deal_id', 'int2,int4,int8'),
    ('deal_payment_schedules', 'due_date', 'date,timestamptz,timestamp,text'),
    ('deal_payment_schedules', 'amount_minor', 'int4,int8,numeric'),
    ('deal_payment_schedules', 'paid_amount_minor', 'int4,int8,numeric'),
    ('deal_payment_schedules', 'status', 'text,varchar,bpchar'),
    ('payments', 'id', 'int2,int4,int8'),
    ('payments', 'deal_id', 'int2,int4,int8'),
    ('payments', 'amount_minor', 'int4,int8,numeric'),
    ('payments', 'method', 'text,varchar,bpchar'),
    ('payments', 'status', 'text,varchar,bpchar'),
    ('payments', 'voided_at', 'timestamptz,timestamp,text'),
    ('payments', 'transfer_id', 'uuid,text,int4,int8'),
    ('payments', 'conversion_id', 'uuid,text,int4,int8'),
    ('payments', 'operation_type', 'text,varchar,bpchar'),
    ('payments', 'exchange_rate', 'numeric,float4,float8'),
    ('payments', 'cash_desk_id', 'uuid,text,int4,int8')
),
required_tables AS (
  SELECT DISTINCT tbl FROM required_columns
),
col_audit AS (
  SELECT
    rc.tbl,
    rc.col_name,
    ic.udt_name AS actual_udt,
    (ic.column_name IS NOT NULL) AS col_exists,
    (ic.column_name IS NOT NULL AND position(ic.udt_name IN rc.allowed_udts) > 0) AS type_compatible
  FROM required_columns rc
  LEFT JOIN information_schema.columns ic
    ON ic.table_schema = 'public'
   AND ic.table_name = rc.tbl
   AND ic.column_name = rc.col_name
),
checks AS (
  -- 1. PostgreSQL server version
  SELECT 10 AS ord, 'PG_VERSION' AS check_name,
         CASE WHEN current_setting('server_version_num')::int >= 150000 THEN 'PASS' ELSE 'WARN' END AS status,
         'version=' || current_setting('server_version') || '; db=' || current_database() AS details

  UNION ALL
  -- 2. Required 8 source tables present in public
  SELECT 20, 'SOURCE_TABLES_PRESENT',
         CASE WHEN COUNT(pt.tablename) = 8 THEN 'PASS' ELSE 'FAIL' END,
         'found=' || COUNT(pt.tablename)::text || '/8; missing=' || COALESCE(
           string_agg(rt.tbl, ', ' ORDER BY rt.tbl) FILTER (WHERE pt.tablename IS NULL), 'NONE'
         )
  FROM required_tables rt
  LEFT JOIN pg_tables pt ON pt.schemaname = 'public' AND pt.tablename = rt.tbl

  UNION ALL
  -- 3. Exact 46 columns & type compatibility for all 6 views of migration 092
  SELECT 30, 'VIEW_COLUMN_AND_TYPE_COMPATIBILITY',
         CASE WHEN COUNT(*) FILTER (WHERE NOT col_exists OR NOT type_compatible) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'ok=' || (COUNT(*) FILTER (WHERE col_exists AND type_compatible))::text || '/' || COUNT(*)::text
         || '; issues=' || COALESCE(
           string_agg(tbl || '.' || col_name || '(' || COALESCE(actual_udt, 'MISSING') || ')', ', ' ORDER BY tbl, col_name)
             FILTER (WHERE NOT col_exists OR NOT type_compatible),
           'NONE'
         )
  FROM col_audit

  UNION ALL
  -- 4. No naming conflicts for marketing_readonly schema or tozon_marketing_readonly role
  SELECT 40, 'NO_SCHEMA_OR_ROLE_CONFLICT',
         CASE WHEN NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'marketing_readonly')
               AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tozon_marketing_readonly')
         THEN 'PASS' ELSE 'WARN' END,
         'schema_exists=' || EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'marketing_readonly')::text
         || '; role_exists=' || EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tozon_marketing_readonly')::text

  UNION ALL
  -- 5. Existing RLS and PUBLIC grants on the 8 source tables
  SELECT 50, 'SOURCE_TABLES_RLS_AND_PUBLIC_ACL',
         CASE WHEN COUNT(*) FILTER (WHERE has_public_priv) = 0 THEN 'PASS' ELSE 'WARN' END,
         'rls_enabled=' || (COUNT(*) FILTER (WHERE relrowsecurity))::text || '/8; public_acl_tables=' || COALESCE(
           string_agg(relname, ', ' ORDER BY relname) FILTER (WHERE has_public_priv), 'NONE'
         )
  FROM (
    SELECT c.relname, c.relrowsecurity,
           EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
             WHERE a.grantee = 0
           ) AS has_public_priv
    FROM required_tables rt
    JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relname = rt.tbl AND c.relkind = 'r'
  ) s

  UNION ALL
  -- 6. Audit SECURITY DEFINER functions in public callable by PUBLIC
  SELECT 60, 'PUBLIC_SECURITY_DEFINER_FUNCTIONS',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END,
         'count=' || COUNT(*)::text || '; names=' || COALESCE(
           string_agg(p.proname, ', ' ORDER BY p.proname), 'NONE'
         )
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef = TRUE
    AND EXISTS (
      SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    )

  UNION ALL
  -- 7. Indexes present on core analytical join tables
  SELECT 70, 'CORE_INDEXES_AUDIT',
         CASE WHEN COUNT(*) >= 8 THEN 'PASS' ELSE 'WARN' END,
         'total_indexes_on_8_tables=' || COUNT(*)::text
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename IN (SELECT tbl FROM required_tables)
)
SELECT check_name, status, details
FROM checks
ORDER BY ord;

COMMIT;
