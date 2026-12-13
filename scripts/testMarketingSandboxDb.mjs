#!/usr/bin/env node
/**
 * M04.3.2 — Safe Silent Local PostgreSQL Connection Verifier for Marketing Sandbox
 *
 * - Prompts for Supabase DB password with ZERO echo (never displayed, never logged, never stored).
 * - Tests BOTH Transaction Pooler (6543) and Session Pooler (5432) via postgres.js + TLS (ssl: 'require').
 * - Executes SELECT 1 and checks presence of the 6 mkt_* tables.
 * - Blocks Production TOZON CRM (yeslzrrcwgcqfxhgbrqk) and POPUTKI.ONLINE fail-closed.
 *
 * Usage:
 *   node scripts/testMarketingSandboxDb.mjs
 *   node scripts/testMarketingSandboxDb.mjs --ref=sxhbruwgjaeoritzpmkh --host=aws-1-eu-central-1.pooler.supabase.com
 */
import postgres from 'postgres';
import { assertSafeMarketingSandboxDbUrl, classifySandboxDbError } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : fallback;
}

const projectRef = getArg('ref', 'sxhbruwgjaeoritzpmkh');
const poolerHost = getArg('host', 'aws-1-eu-central-1.pooler.supabase.com');
const username = `postgres.${projectRef}`;

// Fail-closed guard before prompting
assertSafeMarketingSandboxDbUrl(`postgresql://${username}:placeholder@${poolerHost}:6543/postgres?sslmode=require`);

function readPasswordSilently(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive TTY required for silent password input (do not pass password via CLI args).'));
      return;
    }
    process.stdout.write(promptText);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let password = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(password);
        return;
      }
      if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\nCancelled.\n');
        process.exit(130);
      }
      if (ch === '\u007f' || ch === '\b') {
        if (password.length > 0) password = password.slice(0, -1);
        return;
      }
      password += ch;
    };
    stdin.on('data', onData);
  });
}

async function testEndpoint({ label, port, password }) {
  const sql = postgres({
    host: poolerHost,
    port,
    database: 'postgres',
    username,
    password,
    ssl: 'require',
    prepare: false,
    connect_timeout: 10,
    max: 1,
    onnotice: () => {},
  });

  try {
    const ping = await sql.unsafe('SELECT 1 AS ok, current_database() AS db, current_user AS usr');
    const tables = await sql.unsafe(`
      SELECT COUNT(*)::int AS cnt
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname LIKE 'mkt_%'
        AND relrowsecurity = true
        AND relforcerowsecurity = true
    `);
    console.log(`[PASS] ${label} (${poolerHost}:${port}):`, {
      select1: Number(ping?.[0]?.ok) === 1,
      database: ping?.[0]?.db,
      user: ping?.[0]?.usr,
      mktTablesWithForceRls: tables?.[0]?.cnt ?? 0,
    });
    return true;
  } catch (err) {
    const classified = classifySandboxDbError(err, { host: poolerHost, port });
    console.error(`[FAIL] ${label} (${poolerHost}:${port}):`, classified);
    return false;
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

async function main() {
  console.log('=== TOZON Marketing Sandbox — Safe PostgreSQL Auth Check ===');
  console.log(`Target Host: ${poolerHost}`);
  console.log(`Target User: ${username}`);
  console.log('TLS Mode:    ssl: "require" (prepare: false)');
  console.log('');

  const password = await readPasswordSilently('Enter Supabase DB password (input hidden): ');
  if (!password) {
    console.error('Empty password entered. Aborting.');
    process.exit(1);
  }

  const needsUrlEncoding = encodeURIComponent(password) !== password;
  console.log('');
  console.log('Password diagnostics (zero secrets shown):', {
    hasTemplateBrackets: /^\[.*\]$/.test(password) || /^<.*>$/.test(password),
    hasLeadingOrTrailingSpace: password !== password.trim(),
    needsUrlEncodingInUri: needsUrlEncoding,
    recommendation: needsUrlEncoding
      ? 'Set MARKETING_SANDBOX_DB_PASSWORD in Render Environment directly (no URL-encoding needed), OR URL-encode special chars once in MARKETING_SANDBOX_DATABASE_URL.'
      : 'Password is URI-safe as-is (no brackets, no extra encoding).',
  });
  console.log('');

  const txOk = await testEndpoint({ label: 'Transaction Pooler', port: 6543, password });
  const sessOk = await testEndpoint({ label: 'Session Pooler', port: 5432, password });

  console.log('');
  if (txOk && sessOk) {
    console.log('RESULT: READY (both Transaction Pooler 6543 and Session Pooler 5432 passed SELECT 1).');
    process.exit(0);
  } else {
    console.log('RESULT: BLOCKED (check Supabase Dashboard -> Database -> Reset database password and re-run).');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
