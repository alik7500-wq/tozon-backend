#!/usr/bin/env node
/**
 * M05.3.4 — Isolated Local Restore Validation for Marketing Sandbox Backup (.sql).
 * Restores the backup into a fresh in-memory PGlite database (NEVER touches cloud DB),
 * verifies schema objects, row counts, RLS/FORCE RLS, and outputs a zero-PII JSON report.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const backupArg = process.argv[2];
if (!backupArg) {
  console.error('Usage: node scripts/verifySandboxBackupRestore.mjs <path-to-backup.sql>');
  process.exit(1);
}

const backupPath = resolve(backupArg);
const rawSql = readFileSync(backupPath, 'utf8');
const sizeBytes = statSync(backupPath).size;
const sha256 = createHash('sha256').update(rawSql, 'utf8').digest('hex');

// Strip pg_dump session-only & psql meta-commands (incl. PG 17 \restrict/\unrestrict, transaction_timeout)
// while preserving 100% of DDL, DML, constraints, indexes, sequences, RLS, FORCE RLS, and ACLs.
const sanitizedSql = rawSql
  .replace(/^\s*\\(?:un)?restrict\b.*$/gmi, '-- [pglite-skip] psql restrict meta-command')
  .replace(/^\s*SET\s+transaction_timeout\s*=.*;\s*$/gmi, '-- [pglite-skip] SET transaction_timeout')
  .replace(/^\s*SET\s+default_table_access_method\s*=.*;\s*$/gmi, '-- [pglite-skip] SET default_table_access_method')
  .replace(/^\s*CREATE\s+SCHEMA\s+public;\s*$/gmi, '-- [pglite-skip] CREATE SCHEMA public');

const pg = new PGlite();
try {
  // Prepare Supabase-compatible roles so GRANT/REVOKE statements from PG 17 pg_dump replay accurately
  await pg.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    END $$;
  `);

  await pg.exec(sanitizedSql);
  await pg.exec(`SET TIME ZONE 'UTC';`);

  const tablesRes = await pg.query(`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename LIKE 'mkt_%'
    ORDER BY tablename
  `);
  const mktTables = tablesRes.rows.map((r) => r.tablename);

  const rls091Res = await pg.query(`
    SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS force_rls
    FROM pg_class
    WHERE relnamespace = 'public'::regnamespace
      AND relname IN ('mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions')
    ORDER BY relname
  `);

  const queueRes = await pg.query(`
    SELECT COUNT(*)::int AS cnt,
           md5(COALESCE(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY id), '')) AS full_row_checksum
    FROM public.mkt_lead_ingest_queue t
  `);
  const leadsRes = await pg.query(`
    SELECT COUNT(*)::int AS cnt,
           md5(COALESCE(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY id), '')) AS full_row_checksum
    FROM public.mkt_sandbox_leads t
  `);

  const all091RlsOk = rls091Res.rows.length === 3 && rls091Res.rows.every((r) => r.rls && r.force_rls);
  const passed = mktTables.length >= 13 && all091RlsOk && queueRes.rows[0].cnt >= 15 && leadsRes.rows[0].cnt >= 13;

  const summary = {
    event: 'SANDBOX_BACKUP_RESTORE_VALIDATION',
    status: passed ? 'PASS' : 'FAIL',
    fileName: basename(backupPath),
    sizeBytes,
    sha256,
    restoredMktTablesCount: mktTables.length,
    migration091RlsVerified: all091RlsOk,
    checksumAlgorithm: "UTC md5(COALESCE(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY id), ''))",
    restoredQueueRows: queueRes.rows[0].cnt,
    restoredQueueChecksum: queueRes.rows[0].full_row_checksum,
    restoredLeadsRows: leadsRes.rows[0].cnt,
    restoredLeadsChecksum: leadsRes.rows[0].full_row_checksum,
  };

  console.log(JSON.stringify(summary, null, 2));
  process.exit(passed ? 0 : 1);
} finally {
  await pg.close();
}
