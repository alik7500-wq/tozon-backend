import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { verifyMigration091ServerAccess } from '../leadAds/postgresSandboxClient.js';

const MIGRATION_091_SQL = readFileSync(
  resolve(process.cwd(), 'src/db/migrations/091_mkt_financial_analytics_foundation.sql'),
  'utf8',
);

export const UNIFIED_M05_3_3_VERIFICATION_SQL = `
-- =============================================================================
-- M05.3.3 — UNIFIED READ-ONLY VERIFICATION (CLIENT ACCESS SECURITY + SCHEMA PARITY)
-- Target: tozon-marketing-sandbox (sxhbruwgjaeoritzpmkh) ONLY
-- =============================================================================
WITH
target_tables(tbl, expected_col_count, expected_check_count, expected_custom_idx) AS (
  VALUES
    ('mkt_fx_rate_snapshots', 8, 5, 'idx_mkt_fx_lookup'),
    ('mkt_financial_source_overrides', 13, 3, 'idx_mkt_fso_project_entity'),
    ('mkt_analytics_test_exclusions', 8, 1, 'idx_mkt_ate_org_project_active')
),
expected_columns(tbl, col_name, expected_udt, expected_nullable, must_have_default) AS (
  VALUES
    -- mkt_fx_rate_snapshots (8 cols)
    ('mkt_fx_rate_snapshots', 'id', 'int8', 'NO', TRUE),
    ('mkt_fx_rate_snapshots', 'organization_id', 'int8', 'NO', TRUE),
    ('mkt_fx_rate_snapshots', 'rate_date', 'date', 'NO', FALSE),
    ('mkt_fx_rate_snapshots', 'base_currency', 'text', 'NO', FALSE),
    ('mkt_fx_rate_snapshots', 'quote_currency', 'text', 'NO', FALSE),
    ('mkt_fx_rate_snapshots', 'rate_numeric', 'numeric', 'NO', FALSE),
    ('mkt_fx_rate_snapshots', 'source_name', 'text', 'NO', TRUE),
    ('mkt_fx_rate_snapshots', 'created_at', 'timestamptz', 'NO', TRUE),
    -- mkt_financial_source_overrides (13 cols)
    ('mkt_financial_source_overrides', 'id', 'int8', 'NO', TRUE),
    ('mkt_financial_source_overrides', 'organization_id', 'int8', 'NO', TRUE),
    ('mkt_financial_source_overrides', 'project_id', 'int8', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'entity_type', 'text', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'entity_id', 'int8', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'previous_source_code', 'text', 'YES', FALSE),
    ('mkt_financial_source_overrides', 'new_source_code', 'text', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'new_campaign_id', 'text', 'YES', FALSE),
    ('mkt_financial_source_overrides', 'new_adset_id', 'text', 'YES', FALSE),
    ('mkt_financial_source_overrides', 'new_ad_id', 'text', 'YES', FALSE),
    ('mkt_financial_source_overrides', 'reason', 'text', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'actor_user_id', 'int8', 'NO', FALSE),
    ('mkt_financial_source_overrides', 'created_at', 'timestamptz', 'NO', TRUE),
    -- mkt_analytics_test_exclusions (8 cols)
    ('mkt_analytics_test_exclusions', 'id', 'int8', 'NO', TRUE),
    ('mkt_analytics_test_exclusions', 'organization_id', 'int8', 'NO', TRUE),
    ('mkt_analytics_test_exclusions', 'project_id', 'int8', 'YES', FALSE),
    ('mkt_analytics_test_exclusions', 'rule_type', 'text', 'NO', FALSE),
    ('mkt_analytics_test_exclusions', 'match_value', 'text', 'NO', FALSE),
    ('mkt_analytics_test_exclusions', 'reason', 'text', 'NO', FALSE),
    ('mkt_analytics_test_exclusions', 'is_active', 'bool', 'NO', TRUE),
    ('mkt_analytics_test_exclusions', 'created_at', 'timestamptz', 'NO', TRUE)
),
checks AS (
  -- 1. CLIENT ACCESS SECURITY: Column-level privileges for PUBLIC, anon, authenticated
  SELECT 10 AS ord, 'CLIENT_ACCESS_SECURITY' AS section, 'COLUMN_LEVEL_PRIVILEGES' AS check_name,
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS status,
         'unexpected_grants=' || COUNT(*)::text AS details
  FROM information_schema.column_privileges
  WHERE table_schema = 'public'
    AND table_name IN (SELECT tbl FROM target_tables)
    AND grantee IN ('PUBLIC', 'anon', 'authenticated')

  UNION ALL
  -- 2. CLIENT ACCESS SECURITY: Effective table & column privileges (includes inherited roles!)
  SELECT 11, 'CLIENT_ACCESS_SECURITY', 'EFFECTIVE_TABLE_AND_COL_PRIVS_ANON_AUTH',
         CASE WHEN BOOL_AND(
           NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
           AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
         ) AND COUNT(*) = 3 THEN 'PASS' ELSE 'FAIL' END,
         'tables_checked=' || COUNT(*)::text
  FROM target_tables t
  JOIN pg_class c ON c.relname = t.tbl AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'

  UNION ALL
  -- 3. CLIENT ACCESS SECURITY: Effective sequence privileges (includes inherited roles!) + PUBLIC ACL (grantee=0)
  SELECT 12, 'CLIENT_ACCESS_SECURITY', 'EFFECTIVE_SEQ_AND_PUBLIC_ACL',
         CASE WHEN BOOL_AND(
           NOT has_sequence_privilege('anon', s.oid, 'USAGE,SELECT,UPDATE')
           AND NOT has_sequence_privilege('authenticated', s.oid, 'USAGE,SELECT,UPDATE')
           AND NOT EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(s.relacl, acldefault('S', s.relowner))) a
             WHERE a.grantee = 0
           )
           AND NOT EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(tbl_c.relacl, acldefault('r', tbl_c.relowner))) a
             WHERE a.grantee = 0
           )
         ) AND COUNT(*) = 3 THEN 'PASS' ELSE 'FAIL' END,
         'sequences_and_tables_checked=' || COUNT(*)::text
  FROM target_tables t
  JOIN pg_class tbl_c ON tbl_c.relname = t.tbl AND tbl_c.relnamespace = 'public'::regnamespace AND tbl_c.relkind = 'r'
  JOIN pg_class s ON s.relname = t.tbl || '_id_seq' AND s.relnamespace = 'public'::regnamespace AND s.relkind = 'S'

  UNION ALL
  -- 4. CLIENT ACCESS SECURITY: Role inheritance & BYPASSRLS check for anon / authenticated
  SELECT 13, 'CLIENT_ACCESS_SECURITY', 'INHERITED_ROLES_AND_BYPASSRLS',
         CASE WHEN NOT EXISTS (
           SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated') AND (rolsuper OR rolbypassrls)
         ) AND NOT EXISTS (
           SELECT 1
           FROM pg_auth_members m
           JOIN pg_roles r_member ON r_member.oid = m.member
           JOIN pg_roles r_parent ON r_parent.oid = m.roleid
           WHERE r_member.rolname IN ('anon', 'authenticated')
             AND (r_parent.rolsuper OR r_parent.rolbypassrls)
         ) THEN 'PASS' ELSE 'FAIL' END,
         'memberships=' || COALESCE((
           SELECT string_agg(r_member.rolname || '->' || r_parent.rolname, ', ' ORDER BY r_member.rolname, r_parent.rolname)
           FROM pg_auth_members m
           JOIN pg_roles r_member ON r_member.oid = m.member
           JOIN pg_roles r_parent ON r_parent.oid = m.roleid
           WHERE r_member.rolname IN ('anon', 'authenticated')
         ), 'NONE')

  UNION ALL
  -- 5. CLIENT ACCESS SECURITY: RLS Policies presence & default-deny verification
  SELECT 14, 'CLIENT_ACCESS_SECURITY', 'RLS_POLICIES_DEFAULT_DENY',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'policies_count=' || COUNT(*)::text || ' (0 = strict default-deny under RLS+FORCE RLS)'
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN (SELECT tbl FROM target_tables)

  UNION ALL
  -- 6. SCHEMA PARITY: All 3 tables, 3 sequences, sequence ownership, RLS & FORCE RLS
  SELECT 20, 'SCHEMA_PARITY', 'TABLES_SEQUENCES_OWNERSHIP_RLS',
         CASE WHEN COUNT(*) = 3 AND BOOL_AND(
           c.relrowsecurity
           AND c.relforcerowsecurity
           AND pg_get_serial_sequence('public.' || t.tbl, 'id') = 'public.' || t.tbl || '_id_seq'
         ) THEN 'PASS' ELSE 'FAIL' END,
         'tables_with_rls_and_seq_owner=' || COUNT(*)::text || '/3'
  FROM target_tables t
  JOIN pg_class c ON c.relname = t.tbl AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'

  UNION ALL
  -- 7. SCHEMA PARITY: Exact columns, types (udt_name), NOT NULL, DEFAULT & numeric(14,6)
  SELECT 21, 'SCHEMA_PARITY', 'COLUMNS_TYPES_NOTNULL_DEFAULTS',
         CASE WHEN COUNT(*) = 29
               AND BOOL_AND(
                 act.column_name IS NOT NULL
                 AND act.udt_name = exp.expected_udt
                 AND act.is_nullable = exp.expected_nullable
                 AND ((exp.must_have_default AND act.column_default IS NOT NULL)
                      OR (NOT exp.must_have_default AND act.column_default IS NULL))
                 AND (exp.col_name <> 'rate_numeric' OR (act.numeric_precision = 14 AND act.numeric_scale = 6))
               )
               AND (
                 SELECT COUNT(*) FROM information_schema.columns ic
                 WHERE ic.table_schema = 'public' AND ic.table_name IN (SELECT tbl FROM target_tables)
               ) = 29
         THEN 'PASS' ELSE 'FAIL' END,
         'matched_cols=' || COUNT(act.column_name)::text || '/29'
  FROM expected_columns exp
  LEFT JOIN information_schema.columns act
    ON act.table_schema = 'public'
   AND act.table_name = exp.tbl
   AND act.column_name = exp.col_name

  UNION ALL
  -- 8. SCHEMA PARITY: PRIMARY KEY, UNIQUE (including NULLS NOT DISTINCT), CHECK constraints
  SELECT 22, 'SCHEMA_PARITY', 'PK_UNIQUE_CHECK_CONSTRAINTS',
         CASE WHEN (
           -- 3 PKs on id
           (SELECT COUNT(*) FROM pg_constraint c
            JOIN pg_class r ON r.oid = c.conrelid
            WHERE r.relnamespace = 'public'::regnamespace
              AND r.relname IN (SELECT tbl FROM target_tables)
              AND c.contype = 'p') = 3
           -- Named UNIQUE uq_mkt_fx_org_date_pair_source
           AND EXISTS (
             SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
             WHERE r.relnamespace = 'public'::regnamespace AND r.relname = 'mkt_fx_rate_snapshots'
               AND c.conname = 'uq_mkt_fx_org_date_pair_source' AND c.contype = 'u'
           )
           -- Named UNIQUE NULLS NOT DISTINCT uq_mkt_ate_rule
           AND EXISTS (
             SELECT 1 FROM pg_constraint c
             JOIN pg_class r ON r.oid = c.conrelid
             JOIN pg_index i ON i.indexrelid = c.conindid
             WHERE r.relnamespace = 'public'::regnamespace AND r.relname = 'mkt_analytics_test_exclusions'
               AND c.conname = 'uq_mkt_ate_rule' AND c.contype = 'u' AND i.indnullsnotdistinct = TRUE
           )
           -- Named CHECK chk_mkt_fx_diff_currency + exact CHECK counts (5 + 3 + 1 = 9)
           AND EXISTS (
             SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
             WHERE r.relnamespace = 'public'::regnamespace AND r.relname = 'mkt_fx_rate_snapshots'
               AND c.conname = 'chk_mkt_fx_diff_currency' AND c.contype = 'c'
           )
           AND (
             SELECT COUNT(*) FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
             WHERE r.relnamespace = 'public'::regnamespace
               AND r.relname IN (SELECT tbl FROM target_tables)
               AND c.contype = 'c'
           ) = 9
         ) THEN 'PASS' ELSE 'FAIL' END,
         'pk=3; uq_fx=true; uq_ate_nulls_not_distinct=true; checks=' || (
           SELECT COUNT(*)::text FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
           WHERE r.relnamespace = 'public'::regnamespace
             AND r.relname IN (SELECT tbl FROM target_tables)
             AND c.contype = 'c'
         ) || '/9'

  UNION ALL
  -- 9. SCHEMA PARITY: Custom indexes
  SELECT 23, 'SCHEMA_PARITY', 'CUSTOM_INDEXES',
         CASE WHEN COUNT(*) = 3 THEN 'PASS' ELSE 'FAIL' END,
         'found=' || COALESCE(string_agg(i.indexname, ', ' ORDER BY i.indexname), 'NONE')
  FROM target_tables t
  JOIN pg_indexes i ON i.schemaname = 'public' AND i.tablename = t.tbl AND i.indexname = t.expected_custom_idx
)
SELECT section, check_name, status, details
FROM checks
ORDER BY ord;
`;

describe('M05.3.3 — Unified Read-Only Cloud Verification SQL', () => {
  it('executes unified CLIENT ACCESS SECURITY + SCHEMA PARITY SQL in PGlite and returns 9/9 PASS', async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
    `);
    await pg.exec(`BEGIN;\n${MIGRATION_091_SQL}\nCOMMIT;`);

    const res = await pg.query(UNIFIED_M05_3_3_VERIFICATION_SQL);
    expect(res.rows).toHaveLength(9);
    for (const row of res.rows) {
      expect(row.status, `Check ${row.check_name} failed: ${row.details}`).toBe('PASS');
    }
    await pg.close();
  });

  it('verifies verifyMigration091ServerAccess returns PASS on readable 091 tables and captures FAIL gracefully on denied/missing tables', async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
    `);
    await pg.exec(`BEGIN;\n${MIGRATION_091_SQL}\nCOMMIT;`);

    const passRes = await verifyMigration091ServerAccess(pg);
    expect(passRes.event).toBe('SANDBOX_M05_3_SERVER_ACCESS_CHECK');
    expect(passRes.status).toBe('PASS');
    expect(passRes.current_user).toBeTruthy();
    expect(passRes.tables.mkt_fx_rate_snapshots).toEqual({ readable: true, row_count: 0, error_code: null });
    expect(passRes.tables.mkt_financial_source_overrides).toEqual({ readable: true, row_count: 0, error_code: null });
    expect(passRes.tables.mkt_analytics_test_exclusions).toEqual({ readable: true, row_count: 0, error_code: null });
    expect(JSON.stringify(passRes)).not.toMatch(/password|postgres:\/\/|postgresql:\/\//i);

    // Simulate permission denied (42501) on one table without crashing boot
    const deniedClient = {
      async query(sql) {
        if (sql.includes('current_user')) return { rows: [{ current_user: 'app_reader', session_user: 'app_reader' }] };
        if (sql.includes('mkt_fx_rate_snapshots')) {
          const err = new Error('permission denied');
          err.code = '42501';
          throw err;
        }
        return { rows: [{ cnt: 0 }] };
      },
    };
    const failRes = await verifyMigration091ServerAccess(deniedClient);
    expect(failRes.status).toBe('FAIL');
    expect(failRes.current_user).toBe('app_reader');
    expect(failRes.tables.mkt_fx_rate_snapshots).toEqual({ readable: false, row_count: null, error_code: '42501' });
    expect(failRes.tables.mkt_financial_source_overrides.readable).toBe(true);

    await pg.close();
  });
});
