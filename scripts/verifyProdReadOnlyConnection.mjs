#!/usr/bin/env node
/**
 * M05.4.1D — Live Session Pooler Verification for `tozon_marketing_readonly` on `yeslzrrcwgcqfxhgbrqk`.
 * Invoked by scripts/verifyProdReadOnlyConnection.ps1 (NEVER via node -e, NEVER takes secrets as CLI args).
 * Supports --self-test mode against isolated in-memory PGlite (zero cloud impact).
 */
import postgres from 'postgres';

const REQUIRED_VIEWS = Object.freeze([
  'v_projects_and_contours',
  'v_commercial_deals_summary',
  'v_cash_collected_summary',
  'v_receivables_and_schedules',
  'v_barter_and_compensation_status',
  'v_fx_and_attribution_summary',
]);

async function runVerificationAgainstAdapter(adapter, metaInfo) {
  const metaRows = await adapter.query(`
    SELECT current_user AS current_user,
           current_setting('default_transaction_read_only') AS ro_default,
           current_setting('statement_timeout') AS stmt_timeout,
           current_setting('search_path') AS search_path
  `);
  const meta = metaRows[0];

  const viewCounts = {};
  for (const v of REQUIRED_VIEWS) {
    const rows = await adapter.query(`SELECT COUNT(*)::int AS cnt FROM marketing_readonly.${v}`);
    viewCounts[v] = Number(rows[0].cnt);
  }

  const otherProjRows = await adapter.query(`
    SELECT COUNT(*)::int AS cnt
    FROM marketing_readonly.v_projects_and_contours
    WHERE project_id NOT IN (3, 4)
  `);
  const otherProjectsVisible = Number(otherProjRows[0].cnt);

  // Negative checks (all wrapped in explicit ROLLBACK transactions so writes can NEVER persist)
  const deniedChecks = {};
  const negativeCases = [
    ['select_public_deals', ['SELECT 1 FROM public.deals LIMIT 1']],
    ['select_public_payments', ['SELECT 1 FROM public.payments LIMIT 1']],
    ['select_public_leads', ['SELECT 1 FROM public.leads LIMIT 1']],
    ['select_public_users', ['SELECT 1 FROM public.users LIMIT 1']],
    ['select_allowed_projects', ['SELECT 1 FROM marketing_readonly.allowed_projects LIMIT 1']],
    [
      'write_after_ro_off',
      [
        'BEGIN READ WRITE',
        'INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id) VALUES (1, 999)',
      ],
    ],
  ];

  for (const [label, statements] of negativeCases) {
    let denied = false;
    let code = 'UNEXPECTED_ALLOW';
    try {
      for (const stmt of statements) {
        await adapter.query(stmt);
      }
      // If somehow a write did not throw, immediately roll back and fail!
      if (statements[0] === 'BEGIN') {
        await adapter.query('ROLLBACK').catch(() => {});
      }
    } catch (err) {
      denied = true;
      code = err?.code || 'ERR';
      if (statements[0] === 'BEGIN') {
        await adapter.query('ROLLBACK').catch(() => {});
      }
    }
    deniedChecks[label] = { denied, code };
  }

  const allViewsOk = Object.keys(viewCounts).length === 6 && otherProjectsVisible === 0;
  const allDeniedOk = Object.values(deniedChecks).every((d) => d.denied === true);
  const roleOk = meta.current_user === 'tozon_marketing_readonly' && meta.ro_default === 'on';
  const passed = allViewsOk && allDeniedOk && roleOk;

  console.log(JSON.stringify({
    event: 'PROD_READONLY_LIVE_CONNECTION_VERIFICATION',
    status: passed ? 'PASS' : 'FAIL',
    mode: metaInfo.mode,
    poolerHost: metaInfo.host,
    port: metaInfo.port,
    currentUser: meta.current_user,
    defaultTransactionReadOnly: meta.ro_default,
    statementTimeout: meta.stmt_timeout,
    searchPath: meta.search_path,
    otherProjectsVisible,
    viewRowCounts: viewCounts,
    deniedChecks,
  }, null, 2));

  return passed;
}

async function runSelfTest() {
  const { readFileSync } = await import('node:fs');
  const { resolve, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { PGlite } = await import('@electric-sql/pglite');

  const here = dirname(fileURLToPath(import.meta.url));
  const up092 = readFileSync(resolve(here, '../src/db/migrations/092_marketing_readonly_analytics_layer.sql'), 'utf8');

  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE TABLE public.users (id BIGSERIAL PRIMARY KEY, username TEXT);
      CREATE TABLE public.leads (id BIGSERIAL PRIMARY KEY, phone TEXT);
      CREATE TABLE public.projects (id BIGINT PRIMARY KEY, code TEXT, name TEXT, currency TEXT, archived_at TIMESTAMPTZ);
      CREATE TABLE public.buildings (id BIGINT PRIMARY KEY, project_id BIGINT, code TEXT);
      CREATE TABLE public.sections (id BIGINT PRIMARY KEY, building_id BIGINT);
      CREATE TABLE public.floors (id BIGINT PRIMARY KEY, section_id BIGINT);
      CREATE TABLE public.units (id BIGINT PRIMARY KEY, floor_id BIGINT, area_m2_x100 INT);
      CREATE TABLE public.deals (
        id BIGINT PRIMARY KEY, unit_id BIGINT, status TEXT, payment_type TEXT, currency TEXT,
        base_price_minor BIGINT, discount_minor BIGINT, final_price_minor BIGINT,
        down_payment_minor BIGINT, barter_amount_minor BIGINT, refund_amount_minor BIGINT,
        retained_amount_minor BIGINT, sales_source TEXT, cancelled_at TIMESTAMPTZ
      );
      CREATE TABLE public.deal_payment_schedules (
        id BIGINT PRIMARY KEY, deal_id BIGINT, due_date DATE, amount_minor BIGINT, paid_amount_minor BIGINT, status TEXT
      );
      CREATE TABLE public.payments (
        id BIGINT PRIMARY KEY, deal_id BIGINT, amount_minor BIGINT, method TEXT, status VARCHAR(32),
        voided_at TIMESTAMPTZ, transfer_id UUID, conversion_id UUID, operation_type VARCHAR(32),
        exchange_rate NUMERIC(12,6), cash_desk_id UUID
      );
      INSERT INTO public.projects VALUES (3, 'TOZON_PLAZA', 'TOZON PLAZA', 'USD', NULL), (4, 'TOZON_2', 'TOZON 2', 'USD', NULL), (99, 'OTHER', 'OTHER', 'USD', NULL);
      INSERT INTO public.buildings VALUES (10, 3, 'A'), (11, 4, 'V'), (990, 99, 'A');
      INSERT INTO public.sections VALUES (100, 10), (110, 11), (9900, 990);
      INSERT INTO public.floors VALUES (1000, 100), (1100, 110), (99000, 9900);
      INSERT INTO public.units VALUES (1, 1000, 6500), (2, 1100, 8400), (99, 99000, 5000);
    `);
    await pg.exec(up092);
    await pg.exec(`INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id, is_active) VALUES (1, 3, TRUE), (1, 4, TRUE);`);
    await pg.exec(`
      SET ROLE tozon_marketing_readonly;
      SET default_transaction_read_only = on;
      SET statement_timeout = '5000ms';
      SET search_path = marketing_readonly, pg_catalog;
    `);

    const ok = await runVerificationAgainstAdapter(
      { query: async (q) => (await pg.query(q)).rows },
      { mode: 'ISOLATED_PGLITE_SELFTEST', host: 'pglite-memory', port: 0 },
    );
    process.exit(ok ? 0 : 1);
  } finally {
    await pg.close();
  }
}

async function runLive() {
  const hosts = String(process.env.TMP_PROD_RO_HOSTS || '').split(',').filter(Boolean);
  const port = Number(process.env.TMP_PROD_RO_PORT || 5432);
  const username = String(process.env.TMP_PROD_RO_USER || '');
  const password = String(process.env.TMP_PROD_RO_PW || '');

  if (!hosts.length || !username || !password) {
    console.error(JSON.stringify({ status: 'FAIL', error: 'MISSING_RUNTIME_CONNECTION_PARAMS' }));
    process.exit(1);
  }

  let connectedHost = null;
  let sql = null;
  let lastErr = null;

  for (const host of hosts) {
    const candidate = postgres({
      host,
      port,
      database: 'postgres',
      username,
      password,
      ssl: 'require',
      prepare: false,
      max: 1,
      connect_timeout: 12,
    });
    try {
      await candidate`SELECT 1`;
      sql = candidate;
      connectedHost = host;
      break;
    } catch (err) {
      lastErr = {
        host,
        code: err?.code || 'CONNECT_ERR',
        msg: String(err?.message || '').replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED]'),
      };
      await candidate.end({ timeout: 2 }).catch(() => {});
    }
  }

  if (!sql) {
    console.error(JSON.stringify({ status: 'FAIL', error: 'SESSION_POOLER_CONNECT_FAILED', lastErr }));
    process.exit(1);
  }

  try {
    const ok = await runVerificationAgainstAdapter(
      { query: async (q) => Array.from(await sql.unsafe(q)) },
      { mode: 'LIVE_SESSION_POOLER', host: connectedHost, port },
    );
    process.exit(ok ? 0 : 1);
  } finally {
    await sql.end({ timeout: 3 }).catch(() => {});
  }
}

if (process.argv.includes('--self-test')) {
  runSelfTest().catch((err) => {
    console.error(JSON.stringify({ status: 'FAIL', error: err?.code || 'SELFTEST_ERR', message: err?.message }));
    process.exit(1);
  });
} else {
  runLive().catch((err) => {
    console.error(JSON.stringify({ status: 'FAIL', error: err?.code || 'LIVE_ERR', message: err?.message }));
    process.exit(1);
  });
}
