import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const MIGRATION_091_SQL = readFileSync(
  resolve(MIGRATIONS_DIR, '091_mkt_financial_analytics_foundation.sql'),
  'utf8',
);

export const PREFLIGHT_SQL = `
WITH
ctx AS (
  SELECT current_database() AS db_name, current_user AS db_user, current_schema() AS active_schema
),
existing_091_tables AS (
  SELECT COUNT(*) AS cnt, COALESCE(string_agg(tablename, ', ' ORDER BY tablename), 'NONE') AS names
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename IN ('mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions')
),
existing_091_indexes AS (
  SELECT COUNT(*) AS cnt, COALESCE(string_agg(indexname, ', ' ORDER BY indexname), 'NONE') AS names
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND indexname IN (
      'idx_mkt_fx_lookup',
      'idx_mkt_fso_project_entity',
      'idx_mkt_ate_org_project_active',
      'uq_mkt_fx_org_date_pair_source',
      'uq_mkt_ate_rule'
    )
),
existing_091_constraints AS (
  SELECT COUNT(*) AS cnt, COALESCE(string_agg(c.conname, ', ' ORDER BY c.conname), 'NONE') AS names
  FROM pg_constraint c
  JOIN pg_namespace n ON n.oid = c.connamespace
  WHERE n.nspname = 'public'
    AND c.conname IN ('chk_mkt_fx_diff_currency', 'uq_mkt_fx_org_date_pair_source', 'uq_mkt_ate_rule')
),
roles_check AS (
  SELECT
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AS has_anon,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') AS has_authenticated
),
queue_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    md5(COALESCE(string_agg(id::text, ',' ORDER BY id::text), '')) AS rows_checksum
  FROM public.mkt_lead_ingest_queue
),
leads_stats AS (
  SELECT
    COUNT(*) AS total_rows,
    md5(COALESCE(string_agg(id::text, ',' ORDER BY id::text), '')) AS rows_checksum
  FROM public.mkt_sandbox_leads
)
SELECT 1 AS ord, 'DB_CONTEXT' AS check_name,
       'db=' || db_name || '; user=' || db_user || '; schema=' || active_schema AS value
FROM ctx
UNION ALL
SELECT 2, 'EXISTING_091_TABLES', 'count=' || cnt || '; names=' || names FROM existing_091_tables
UNION ALL
SELECT 3, 'EXISTING_091_INDEXES', 'count=' || cnt || '; names=' || names FROM existing_091_indexes
UNION ALL
SELECT 4, 'EXISTING_091_CONSTRAINTS', 'count=' || cnt || '; names=' || names FROM existing_091_constraints
UNION ALL
SELECT 5, 'ROLES_DEPENDENCY', 'anon=' || has_anon || '; authenticated=' || has_authenticated FROM roles_check
UNION ALL
SELECT 6, 'BASELINE_mkt_lead_ingest_queue', 'total_rows=' || total_rows || '; checksum=' || rows_checksum FROM queue_stats
UNION ALL
SELECT 7, 'BASELINE_mkt_sandbox_leads', 'total_rows=' || total_rows || '; checksum=' || rows_checksum FROM leads_stats
ORDER BY ord;
`;

export const POSTFLIGHT_SQL = `
WITH
target_tables AS (
  SELECT unnest(ARRAY[
    'mkt_fx_rate_snapshots',
    'mkt_financial_source_overrides',
    'mkt_analytics_test_exclusions'
  ]) AS tbl
),
target_sequences AS (
  SELECT unnest(ARRAY[
    'mkt_fx_rate_snapshots_id_seq',
    'mkt_financial_source_overrides_id_seq',
    'mkt_analytics_test_exclusions_id_seq'
  ]) AS seq_name
),
table_security AS (
  SELECT
    t.tbl,
    c.oid IS NOT NULL AS table_exists,
    COALESCE(c.relrowsecurity, FALSE) AS rls_enabled,
    COALESCE(c.relforcerowsecurity, FALSE) AS force_rls_enabled,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      WHERE a.grantee = 0
        AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
    ) END AS public_acl_dml,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'anon'
        AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
    ) END AS anon_acl_dml,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated'
        AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
    ) END AS auth_acl_dml
  FROM target_tables t
  LEFT JOIN pg_class c
    ON c.relname = t.tbl
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'r'
),
sequence_security AS (
  SELECT
    s.seq_name,
    c.oid IS NOT NULL AS seq_exists,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) a
      WHERE a.grantee = 0
        AND a.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
    ) END AS public_seq_acl,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'anon'
        AND a.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
    ) END AS anon_seq_acl,
    CASE WHEN c.oid IS NULL THEN NULL ELSE EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated'
        AND a.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
    ) END AS auth_seq_acl
  FROM target_sequences s
  LEFT JOIN pg_class c
    ON c.relname = s.seq_name
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'S'
),
constraints_check AS (
  SELECT
    t.tbl,
    COALESCE(string_agg(c.conname || '(' || c.contype::text || ')', ', ' ORDER BY c.conname), 'NONE') AS constraints_list
  FROM target_tables t
  LEFT JOIN pg_class r ON r.relname = t.tbl AND r.relnamespace = 'public'::regnamespace
  LEFT JOIN pg_constraint c ON c.conrelid = r.oid
  GROUP BY t.tbl
),
indexes_check AS (
  SELECT
    t.tbl,
    COALESCE(string_agg(i.indexname, ', ' ORDER BY i.indexname), 'NONE') AS indexes_list
  FROM target_tables t
  LEFT JOIN pg_indexes i ON i.schemaname = 'public' AND i.tablename = t.tbl
  GROUP BY t.tbl
),
columns_parity AS (
  SELECT
    t.tbl,
    COUNT(col.column_name) AS col_count,
    COALESCE(string_agg(col.column_name || ':' || col.udt_name, ', ' ORDER BY col.ordinal_position), 'NONE') AS cols_spec
  FROM target_tables t
  LEFT JOIN information_schema.columns col
    ON col.table_schema = 'public' AND col.table_name = t.tbl
  GROUP BY t.tbl
),
queue_after AS (
  SELECT
    COUNT(*) AS total_rows,
    md5(COALESCE(string_agg(id::text, ',' ORDER BY id::text), '')) AS rows_checksum
  FROM public.mkt_lead_ingest_queue
),
leads_after AS (
  SELECT
    COUNT(*) AS total_rows,
    md5(COALESCE(string_agg(id::text, ',' ORDER BY id::text), '')) AS rows_checksum
  FROM public.mkt_sandbox_leads
),
new_tables_rows AS (
  SELECT
    (SELECT COUNT(*) FROM public.mkt_fx_rate_snapshots) AS fx_rows,
    (SELECT COUNT(*) FROM public.mkt_financial_source_overrides) AS fso_rows,
    (SELECT COUNT(*) FROM public.mkt_analytics_test_exclusions) AS ate_rows
)
SELECT 10 AS ord, 'TABLE_SECURITY_' || tbl AS check_name,
       'exists=' || table_exists
       || '; rls=' || rls_enabled
       || '; force_rls=' || force_rls_enabled
       || '; public_acl_dml=' || public_acl_dml
       || '; anon_acl_dml=' || anon_acl_dml
       || '; auth_acl_dml=' || auth_acl_dml AS value
FROM table_security
UNION ALL
SELECT 15, 'SEQUENCE_SECURITY_' || seq_name,
       'exists=' || seq_exists
       || '; public_seq_acl=' || public_seq_acl
       || '; anon_seq_acl=' || anon_seq_acl
       || '; auth_seq_acl=' || auth_seq_acl
FROM sequence_security
UNION ALL
SELECT 20, 'CONSTRAINTS_' || tbl, constraints_list FROM constraints_check
UNION ALL
SELECT 30, 'INDEXES_' || tbl, indexes_list FROM indexes_check
UNION ALL
SELECT 40, 'SCHEMA_PARITY_' || tbl, 'cols=' || col_count || '; ' || cols_spec FROM columns_parity
UNION ALL
SELECT 50, 'POST_mkt_lead_ingest_queue', 'total_rows=' || total_rows || '; checksum=' || rows_checksum FROM queue_after
UNION ALL
SELECT 51, 'POST_mkt_sandbox_leads', 'total_rows=' || total_rows || '; checksum=' || rows_checksum FROM leads_after
UNION ALL
SELECT 52, 'NEW_091_TABLES_ROW_COUNTS', 'fx=' || fx_rows || '; fso=' || fso_rows || '; ate=' || ate_rows FROM new_tables_rows
ORDER BY ord, check_name;
`;

export const GUARDED_ROLLBACK_SQL = `
BEGIN;

DO $$
DECLARE
  v_fx_cnt BIGINT := 0;
  v_fso_cnt BIGINT := 0;
  v_ate_cnt BIGINT := 0;
BEGIN
  IF to_regclass('public.mkt_fx_rate_snapshots') IS NOT NULL THEN
    LOCK TABLE public.mkt_fx_rate_snapshots IN ACCESS EXCLUSIVE MODE;
    EXECUTE 'SELECT COUNT(*) FROM public.mkt_fx_rate_snapshots' INTO v_fx_cnt;
  END IF;
  IF to_regclass('public.mkt_financial_source_overrides') IS NOT NULL THEN
    LOCK TABLE public.mkt_financial_source_overrides IN ACCESS EXCLUSIVE MODE;
    EXECUTE 'SELECT COUNT(*) FROM public.mkt_financial_source_overrides' INTO v_fso_cnt;
  END IF;
  IF to_regclass('public.mkt_analytics_test_exclusions') IS NOT NULL THEN
    LOCK TABLE public.mkt_analytics_test_exclusions IN ACCESS EXCLUSIVE MODE;
    EXECUTE 'SELECT COUNT(*) FROM public.mkt_analytics_test_exclusions' INTO v_ate_cnt;
  END IF;

  IF v_fx_cnt > 0 OR v_fso_cnt > 0 OR v_ate_cnt > 0 THEN
    RAISE EXCEPTION
      'ROLLBACK_ABORTED_NON_EMPTY_TABLES: fx=%, fso=%, ate=%. Manual export/review required before dropping.',
      v_fx_cnt, v_fso_cnt, v_ate_cnt;
  END IF;
END $$;

DROP TABLE IF EXISTS public.mkt_analytics_test_exclusions;
DROP TABLE IF EXISTS public.mkt_financial_source_overrides;
DROP TABLE IF EXISTS public.mkt_fx_rate_snapshots;

COMMIT;
`;

describe('M05.3.1 — Cloud Migration 091 SQL Verification (Preflight, Migration, Postflight, Guarded Rollback)', () => {
  it('verifies all 4 SQL scripts in isolated PGlite with UUID queue IDs, anon/authenticated roles, sequence ACLs, FX multi-source & guarded rollback', async () => {
    const pg = new PGlite();

    // Setup Supabase-like roles and M01-M04 baseline tables (with UUID id on mkt_lead_ingest_queue!)
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE TABLE public.mkt_lead_ingest_queue (
        id UUID PRIMARY KEY,
        payload TEXT NOT NULL
      );
      CREATE TABLE public.mkt_sandbox_leads (
        id BIGSERIAL PRIMARY KEY,
        project_id BIGINT NOT NULL
      );
      INSERT INTO public.mkt_lead_ingest_queue (id, payload) VALUES
        ('11111111-1111-1111-1111-111111111111', 'q1'),
        ('22222222-2222-2222-2222-222222222222', 'q2');
      INSERT INTO public.mkt_sandbox_leads (project_id) VALUES (101), (101), (202);
    `);

    // 1. Run Preflight (must succeed with UUID id, no MAX(uuid) error)
    const preRes = await pg.query(PREFLIGHT_SQL);
    const preMap = Object.fromEntries(preRes.rows.map((r) => [r.check_name, r.value]));
    expect(preMap.EXISTING_091_TABLES).toBe('count=0; names=NONE');
    expect(preMap.EXISTING_091_INDEXES).toBe('count=0; names=NONE');
    expect(preMap.EXISTING_091_CONSTRAINTS).toBe('count=0; names=NONE');
    expect(preMap.ROLES_DEPENDENCY).toBe('anon=true; authenticated=true');

    // 2. Apply Migration 091 inside transaction + test idempotent re-run
    await pg.exec(`BEGIN;\n${MIGRATION_091_SQL}\nCOMMIT;`);
    await pg.exec(`BEGIN;\n${MIGRATION_091_SQL}\nCOMMIT;`);

    // 3. Run Postflight (ACL grantee=0 for PUBLIC, anon/authenticated on tables AND sequences, checksums intact)
    const postRes = await pg.query(POSTFLIGHT_SQL);
    const postMap = Object.fromEntries(postRes.rows.map((r) => [r.check_name, r.value]));

    for (const tbl of ['mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions']) {
      expect(postMap[`TABLE_SECURITY_${tbl}`]).toBe(
        'exists=true; rls=true; force_rls=true; public_acl_dml=false; anon_acl_dml=false; auth_acl_dml=false',
      );
    }
    for (const seq of [
      'mkt_fx_rate_snapshots_id_seq',
      'mkt_financial_source_overrides_id_seq',
      'mkt_analytics_test_exclusions_id_seq',
    ]) {
      expect(postMap[`SEQUENCE_SECURITY_${seq}`]).toBe(
        'exists=true; public_seq_acl=false; anon_seq_acl=false; auth_seq_acl=false',
      );
    }

    // Exact checksum & row count preservation of existing M01-M04 tables
    expect(postMap.POST_mkt_lead_ingest_queue).toBe(preMap.BASELINE_mkt_lead_ingest_queue);
    expect(postMap.POST_mkt_sandbox_leads).toBe(preMap.BASELINE_mkt_sandbox_leads);
    expect(postMap.NEW_091_TABLES_ROW_COUNTS).toBe('fx=0; fso=0; ate=0');

    // 4. Verify historical FX multi-source support & project isolation on exclusions
    await pg.query(
      `INSERT INTO public.mkt_fx_rate_snapshots (organization_id, rate_date, base_currency, quote_currency, rate_numeric, source_name)
       VALUES
         (1, '2026-11-15', 'USD', 'TJS', 10.700000, 'NBT_OFFICIAL'),
         (1, '2026-11-15', 'USD', 'TJS', 10.750000, 'CRM_INTERNAL_RATE')`,
    );
    await pg.query(
      `INSERT INTO public.mkt_analytics_test_exclusions (organization_id, project_id, rule_type, match_value, reason)
       VALUES
         (1, 101, 'MARKER_TAG', 'QA_SYNTH', 'Project 101 QA marker'),
         (1, 202, 'MARKER_TAG', 'QA_SYNTH', 'Project 202 QA marker'),
         (1, NULL, 'MARKER_TAG', 'GLOBAL_QA', 'Org-wide QA marker')`,
    );
    // Duplicate org-wide NULL project_id rule MUST be rejected (UNIQUE NULLS NOT DISTINCT)
    await expect(
      pg.query(
        `INSERT INTO public.mkt_analytics_test_exclusions (organization_id, project_id, rule_type, match_value, reason)
         VALUES (1, NULL, 'MARKER_TAG', 'GLOBAL_QA', 'Duplicate org-wide marker')`,
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    // 5. Guarded Rollback MUST abort when tables are non-empty (locking tables first)
    await expect(pg.exec(GUARDED_ROLLBACK_SQL)).rejects.toThrow(/ROLLBACK_ABORTED_NON_EMPTY_TABLES/);
    // Ensure transaction was rolled back cleanly and tables still exist with their rows
    await pg.exec('ROLLBACK;').catch(() => {});
    const fxCount = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_fx_rate_snapshots');
    expect(fxCount.rows[0].cnt).toBe(2);

    // 6. When tables are empty, Guarded Rollback drops ONLY the 3 migration-091 tables and preserves M01-M04 data
    await pg.exec(`
      DELETE FROM public.mkt_fx_rate_snapshots;
      DELETE FROM public.mkt_analytics_test_exclusions;
    `);
    await pg.exec(GUARDED_ROLLBACK_SQL);

    const afterRollback = await pg.query(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public'
         AND tablename IN ('mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions')`,
    );
    expect(afterRollback.rows).toHaveLength(0);

    const queueStillIntact = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_ingest_queue');
    expect(queueStillIntact.rows[0].cnt).toBe(2);

    await pg.close();
  });
});
