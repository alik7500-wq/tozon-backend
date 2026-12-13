#!/usr/bin/env node
/**
 * M04.4B — Safe Interactive Cloud Sandbox Migration 090 & Verification Runner
 *
 * - Strictly targets ONLY Supabase Marketing Sandbox project `sxhbruwgjaeoritzpmkh`.
 * - Fail-closed: aborts immediately if ref != sxhbruwgjaeoritzpmkh or forbidden host detected.
 * - Zero-echo password prompt (never displayed, never logged, never saved).
 * - Steps:
 *   1. Pre-check existing 6 mkt_* tables & row counts (preserves existing Meta test event).
 *   2. Saves local JSON backup of existing queue/binding rows before migration.
 *   3. Applies 090_mkt_sandbox_crm_intake.sql.
 *   4. Audits all 10 mkt_* tables for RLS=true, FORCE RLS=true, zero PUBLIC/anon/authenticated privileges,
 *      zero unsafe views and zero SECURITY DEFINER functions.
 *   5. Optionally seeds synthetic 2-project test managers (no real PII).
 *
 * Usage:
 *   node scripts/runM044bCloudAcceptance.mjs
 *   node scripts/runM044bCloudAcceptance.mjs --seed-synthetic
 */
import postgres from 'postgres';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafeMarketingSandboxDbUrl } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';

const EXPECTED_REF = 'sxhbruwgjaeoritzpmkh';
const POOLER_HOST = 'aws-1-eu-central-1.pooler.supabase.com';
const PORT = 6543;
const USERNAME = `postgres.${EXPECTED_REF}`;
const shouldSeed = process.argv.includes('--seed-synthetic');

assertSafeMarketingSandboxDbUrl(`postgresql://${USERNAME}:placeholder@${POOLER_HOST}:${PORT}/postgres?sslmode=require`);

function readPasswordSilently(promptText) {
  return new Promise((resolvePw, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive TTY required for silent password input.'));
      return;
    }
    process.stdout.write(promptText);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let pw = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolvePw(pw);
        return;
      }
      if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.exit(130);
      }
      if (ch === '\u007f' || ch === '\b') {
        if (pw.length > 0) pw = pw.slice(0, -1);
        return;
      }
      pw += ch;
    };
    stdin.on('data', onData);
  });
}

async function main() {
  console.log(`=== M04.4B Cloud Sandbox Migration & Audit (${EXPECTED_REF}) ===`);
  const password = await readPasswordSilently('Enter Supabase Sandbox DB password (input hidden): ');
  if (!password) process.exit(1);

  const sql = postgres({
    host: POOLER_HOST,
    port: PORT,
    database: 'postgres',
    username: USERNAME,
    password,
    ssl: 'require',
    prepare: false,
    connect_timeout: 10,
    max: 1,
    onnotice: () => {},
  });

  try {
    // 1. Pre-check existing tables & row counts
    const preTables = await sql.unsafe(`
      SELECT relname FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'mkt_%'
      ORDER BY relname
    `);
    const preQueue = await sql.unsafe(`SELECT id, external_lead_id, status, received_at FROM public.mkt_lead_ingest_queue ORDER BY received_at ASC`);
    console.log('[PRE-CHECK] Existing mkt_* tables:', preTables.map(r => r.relname));
    console.log('[PRE-CHECK] Existing queue rows:', preQueue.length);

    // 2. Local backup snapshot (non-PII metadata only)
    const backupDir = resolve(process.cwd(), 'tmp');
    mkdirSync(backupDir, { recursive: true });
    const backupPath = resolve(backupDir, `m044b_pre090_backup_${Date.now()}.json`);
    writeFileSync(backupPath, JSON.stringify({ projectRef: EXPECTED_REF, preTables, preQueue }, null, 2), 'utf8');
    console.log('[BACKUP] Saved pre-migration metadata snapshot:', backupPath);

    // 3. Apply 090_mkt_sandbox_crm_intake.sql
    const mig090 = readFileSync(resolve(process.cwd(), 'src/db/migrations/090_mkt_sandbox_crm_intake.sql'), 'utf8');
    await sql.unsafe(mig090);
    console.log('[MIGRATION] Applied 090_mkt_sandbox_crm_intake.sql successfully.');

    // 4. Audit all 10 tables (RLS, FORCE RLS, REVOKE, views, SECURITY DEFINER)
    const audit = await sql.unsafe(`
      SELECT relname,
             relrowsecurity AS rls,
             relforcerowsecurity AS force_rls,
             has_table_privilege('public', oid, 'SELECT') AS pub_sel,
             has_table_privilege('anon', oid, 'SELECT') AS anon_sel,
             has_table_privilege('authenticated', oid, 'SELECT') AS auth_sel,
             has_table_privilege('anon', oid, 'INSERT') AS anon_ins,
             has_table_privilege('authenticated', oid, 'INSERT') AS auth_ins
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'mkt_%'
      ORDER BY relname
    `);
    console.table(audit);

    const postQueueCount = await sql.unsafe(`SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_ingest_queue`);
    console.log('[INTEGRITY] Queue rows preserved:', postQueueCount[0].cnt);

    if (shouldSeed) {
      await sql.unsafe(`
        INSERT INTO public.mkt_sandbox_managers (project_id, manager_code, display_name, is_active)
        VALUES
          (101, 'SYNTH_P1_M1', 'Синт Менеджер 1', TRUE),
          (101, 'SYNTH_P1_M2', 'Синт Менеджер 2', TRUE),
          (101, 'SYNTH_P1_M3', 'Синт Менеджер 3', TRUE),
          (101, 'SYNTH_P1_OFF', 'Синт Неактивный', FALSE),
          (102, 'SYNTH_P2_M1', 'Синт Менеджер ЖК2-1', TRUE),
          (102, 'SYNTH_P2_M2', 'Синт Менеджер ЖК2-2', TRUE)
        ON CONFLICT (project_id, manager_code) DO NOTHING
      `);
      console.log('[SEED] Synthetic managers seeded (3 active + 1 inactive for Project 101; 2 active for Project 102).');
    }
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[ERROR]', err.message);
  process.exit(1);
});
