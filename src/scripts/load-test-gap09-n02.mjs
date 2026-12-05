/**
 * Reproducible 2-process PostgreSQL + PostgREST Load Test Harness for GAP-09A.2 (N-02 / A52).
 *
 * Aligned with real production contracts:
 *   - Uses real `public.crm_event_outbox` (enqueued automatically by SQL triggers on
 *     `leads`, `lead_assignment_history`, `lead_communications` — no duplicate manual inserts)
 *   - Parses `POST /api/outbox/run-once` contract `{ claimed, done, retried, quarantined, leaseLost, skipped }`
 *   - Verifies real DB effects & zero duplicates in `tasks(event_ref, rule_key)`,
 *     `user_notifications(dedupe_key)`, `crm_automation_executions(rule_id, event_key)`, and `crm_event_outbox`
 *   - Separates `apiBenchmarkStatus` from full `acceptanceStatus` (`N-02`/`A52` PASS requires
 *     known baseline, `scale >= 2`, browser UI latency, and history verification)
 *   - Runs a pre-load contract preflight across all endpoints, distribution, and outbox
 *
 * Safety:
 *   - Refuses production ref `yeslzrrcwgcqfxhgbrqk`, requires `NODE_ENV=test` in workers
 *   - Exits with code 2 (NOT_RUN) without fake measurements when test PG/PostgREST env is absent
 *   - No `process.exit()` before `finally` cleanup completes
 */
import os from 'node:os';
import { execSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import { CANONICAL_STAGES } from '../modules/leads/leadDomain.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(serverRoot, '..');

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';

export const N02_CRITERIA = Object.freeze({
  readApiP95MsMax: 1500,
  pushEventP95MsMax: 3000,
  pollingEventP95MsMax: 7000,
  minBackendProcesses: 2,
  minUserSessions: 10,
  requiredScale: 2
});

function parsePositiveInt(rawValue, name, minValue) {
  const num = Number(rawValue);
  if (!Number.isInteger(num) || num < minValue) {
    throw new Error(`Invalid parameter ${name}: expected integer >= ${minValue}, got "${rawValue}"`);
  }
  return num;
}

export function parseLoadConfig(env = process.env, argv = process.argv.slice(2)) {
  const argMap = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const next = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      argMap.set(token.slice(2), next);
    }
  }

  const rawBaseline = argMap.get('baseline-leads') ?? env.LOAD_BASELINE_LEADS;
  const baselineVolumeKnown = rawBaseline !== undefined && rawBaseline !== null && String(rawBaseline).trim() !== '';
  const baseLeads = baselineVolumeKnown
    ? parsePositiveInt(rawBaseline, '--baseline-leads', 10)
    : parsePositiveInt(argMap.get('base-leads') ?? env.LOAD_BASE_LEADS ?? 500, '--base-leads', 10);

  const scale = parsePositiveInt(argMap.get('scale') ?? env.LOAD_SCALE ?? 2, '--scale', 1);
  const sessions = parsePositiveInt(argMap.get('sessions') ?? env.LOAD_SESSIONS ?? 10, '--sessions', 10);
  const backendProcesses = parsePositiveInt(argMap.get('backends') ?? env.LOAD_BACKENDS ?? 2, '--backends', 2);
  const warmupMs = parsePositiveInt(argMap.get('warmup-ms') ?? env.LOAD_WARMUP_MS ?? 5000, '--warmup-ms', 500);
  const measureMs = parsePositiveInt(argMap.get('measure-ms') ?? env.LOAD_MEASURE_MS ?? 15000, '--measure-ms', 1000);
  const requestTimeoutMs = parsePositiveInt(argMap.get('timeout-ms') ?? env.LOAD_REQUEST_TIMEOUT_MS ?? 8000, '--timeout-ms', 500);
  const projectsCount = parsePositiveInt(argMap.get('projects') ?? env.LOAD_PROJECTS ?? 4, '--projects', 2);
  const managersCount = parsePositiveInt(argMap.get('managers') ?? env.LOAD_MANAGERS ?? 20, '--managers', 4);
  const managerCapacity = parsePositiveInt(argMap.get('capacity') ?? env.LOAD_MANAGER_CAPACITY ?? 150, '--capacity', 10);
  const hasBrowserUiLatency = (argMap.get('browser-ui-verified') ?? env.LOAD_BROWSER_UI_VERIFIED) === 'true';
  const hasHistoryVerification = (argMap.get('history-verified') ?? env.LOAD_HISTORY_VERIFIED) === 'true';
  const outPath = argMap.get('out') || env.LOAD_REPORT_OUT || null;

  return {
    baseLeads,
    scale,
    totalLeads: baseLeads * scale,
    baselineVolumeKnown,
    scaleSatisfies2x: baselineVolumeKnown && scale >= N02_CRITERIA.requiredScale,
    hasBrowserUiLatency,
    hasHistoryVerification,
    benchmarkMode: baselineVolumeKnown && scale >= 2 ? 'SCALED_2X_FROM_BASELINE' : 'API_BENCHMARK_ONLY',
    scaleCaveat: !baselineVolumeKnown
      ? 'Production baseline row counts are unknown in repo; full N-02/A52 acceptance remains PARTIAL'
      : (scale < 2 ? `scale=${scale} does not satisfy 2x requirement` : 'Scaled >= 2x from supplied baseline'),
    sessions,
    backendProcesses,
    warmupMs,
    measureMs,
    requestTimeoutMs,
    projectsCount,
    managersCount,
    managerCapacity,
    outPath
  };
}

export function checkEnvironmentSafety(env = process.env) {
  const sources = [
    env.TEST_DATABASE_URL,
    env.TEST_SUPABASE_URL,
    env.DATABASE_URL,
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    env.TEST_SUPABASE_SERVICE_ROLE_KEY,
    env.PGHOST
  ].filter(Boolean);

  for (const src of sources) {
    if (String(src).includes(PRODUCTION_PROJECT_REF)) {
      return {
        ok: false,
        exitCode: 2,
        status: 'NOT_RUN',
        reason: 'FATAL_PRODUCTION_REFERENCE_DETECTED: refusing to run load test against production'
      };
    }
  }

  if (!env.TEST_DATABASE_URL || !env.TEST_SUPABASE_URL || !(env.TEST_SUPABASE_SERVICE_ROLE_KEY || env.TEST_SUPABASE_KEY)) {
    return {
      ok: false,
      exitCode: 2,
      status: 'NOT_RUN',
      reason: 'Missing isolated test PostgreSQL + PostgREST configuration (requires TEST_DATABASE_URL, TEST_SUPABASE_URL, TEST_SUPABASE_SERVICE_ROLE_KEY)'
    };
  }

  return { ok: true };
}

export function computePercentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return Number(sortedValues[idx].toFixed(2));
}

export function summarizeLatencies(samples, errors = 0, timeouts = 0, durationMs = 1) {
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const seconds = Math.max(0.001, durationMs / 1000);
  return {
    count,
    errors,
    timeouts,
    rps: Number(((count + errors) / seconds).toFixed(2)),
    p50_ms: computePercentile(sorted, 50),
    p95_ms: computePercentile(sorted, 95),
    p99_ms: computePercentile(sorted, 99),
    max_ms: count ? Number(sorted[count - 1].toFixed(2)) : null
  };
}

export function parseOutboxRunOnceResult(body) {
  const d = body?.data || {};
  return {
    skipped: Boolean(d.skipped),
    reason: d.reason || null,
    claimed: Number(d.claimed || 0),
    done: Number(d.done || 0),
    retried: Number(d.retried || 0),
    quarantined: Number(d.quarantined || 0),
    leaseLost: Number(d.leaseLost || 0)
  };
}

export const MANDATORY_METRIC_KEYS = Object.freeze([
  'leads_list_page1',
  'leads_list_next_cursor',
  'leads_list_filtered',
  'leads_board',
  'leads_board_column_more',
  'lead_card_detail',
  'leads_stats',
  'leads_performance',
  'updates_event_a_to_b',
  'webhook_to_db',
  'distribution_pool_run_once',
  'outbox_run_once',
  'export_separate'
]);

export const READ_API_METRIC_KEYS = Object.freeze([
  'leads_list_page1',
  'leads_list_next_cursor',
  'leads_list_filtered',
  'leads_board',
  'leads_board_column_more',
  'lead_card_detail',
  'leads_stats',
  'leads_performance'
]);

export function evaluateN02Pass(measurement, invariants, config = {}) {
  const allMandatoryNonZero = MANDATORY_METRIC_KEYS.every((k) => (measurement[k]?.count || 0) > 0);
  const readP95Ok = READ_API_METRIC_KEYS.every((k) => {
    const stat = measurement[k];
    return stat && stat.count > 0 && stat.p95_ms !== null && stat.p95_ms <= N02_CRITERIA.readApiP95MsMax;
  });
  const updatesStat = measurement.updates_event_a_to_b;
  const updatesOk = Boolean(
    updatesStat &&
    updatesStat.count > 0 &&
    updatesStat.p95_ms !== null &&
    updatesStat.p95_ms <= N02_CRITERIA.pollingEventP95MsMax
  );
  const noHttpErrors = Object.values(measurement).every((s) => (s?.errors || 0) === 0 && (s?.timeouts || 0) === 0);

  const workersProcessed = (
    (invariants.distributionAssignedCount || 0) > 0 &&
    (invariants.outboxDoneCount || 0) > 0 &&
    (invariants.outboxEffectsCreated || 0) > 0
  );

  const invariantsOk = (
    invariants.duplicateWebhookLeads === 0 &&
    invariants.webhookResponseMismatches === 0 &&
    invariants.accessViolations === 0 &&
    invariants.capacityViolations === 0 &&
    invariants.outboxDuplicateEffects === 0 &&
    invariants.taskEffectDuplicates === 0 &&
    invariants.notificationDuplicates === 0 &&
    invariants.automationExecutionDuplicates === 0 &&
    invariants.cleanupErrors.length === 0 &&
    workersProcessed
  );

  const apiBenchmarkPassed = allMandatoryNonZero && readP95Ok && updatesOk && noHttpErrors && invariantsOk;
  const fullAcceptanceConditionsMet = (
    apiBenchmarkPassed &&
    Boolean(config.baselineVolumeKnown) &&
    Number(config.scale || 0) >= N02_CRITERIA.requiredScale &&
    Boolean(config.hasBrowserUiLatency) &&
    Boolean(config.hasHistoryVerification)
  );

  const apiBenchmarkStatus = apiBenchmarkPassed ? 'PASS' : 'FAIL';
  const acceptanceStatus = !apiBenchmarkPassed
    ? 'FAIL'
    : (fullAcceptanceConditionsMet ? 'PASS' : 'PARTIAL');

  return {
    passed: apiBenchmarkPassed,
    apiBenchmarkStatus,
    acceptanceStatus,
    checks: {
      allMandatoryNonZero,
      readP95Ok,
      updatesOk,
      noHttpErrors,
      workersProcessed,
      invariantsOk,
      baselineVolumeKnown: Boolean(config.baselineVolumeKnown),
      scale2xMet: Boolean(config.baselineVolumeKnown) && Number(config.scale || 0) >= 2,
      hasBrowserUiLatency: Boolean(config.hasBrowserUiLatency),
      hasHistoryVerification: Boolean(config.hasHistoryVerification)
    }
  };
}

function safeGitSha(cwd) {
  try {
    return execSync('git rev-parse HEAD', { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

function collectRuntimeMetadata(config) {
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    cpus: os.cpus().length,
    totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
    backendSha: safeGitSha(serverRoot),
    frontendSha: safeGitSha(path.join(repoRoot, 'client')),
    criteria: N02_CRITERIA,
    volumeConfig: config,
    uiLatencyNote: 'updates_event_a_to_b measures Process A write -> Process B /api/leads/updates visibility; browser UI render latency must be measured separately in real browser.'
  };
}

async function runBackendWorkerProcess(port, jwtSecret, webhookSecret) {
  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.JWT_SECRET = jwtSecret;
  process.env.WEBHOOK_SECRET = webhookSecret;
  process.env.SUPABASE_URL = process.env.TEST_SUPABASE_URL;
  process.env.SUPABASE_KEY = process.env.TEST_SUPABASE_KEY || process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || process.env.TEST_SUPABASE_KEY;
  process.env.INSTAGRAM_LIVE_SYNC_ENABLED = 'false';
  process.env.MOIZVONKI_ENABLED = 'false';
  process.env.CALL_AI_WORKER_ENABLED = 'false';
  process.env.CALL_AI_ANALYSIS_ENABLED = 'false';
  process.env.TELEGRAM_BOT_ENABLED = 'false';

  const { connectDB } = await import('../db/connection.js');
  connectDB();
  const { app } = await import('../app.js');

  const server = await new Promise((resolve) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });

  process.send?.({ type: 'READY', port: server.address().port });

  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

function spawnBackendProcess(port, envExtras) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, '--backend-worker', String(port)], {
      env: { ...process.env, ...envExtras },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    const timeout = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`Backend worker on port ${port} startup timeout`));
    }, 20000);

    let stderrBuf = '';
    child.stdout?.resume();
    child.stderr?.on('data', (d) => { stderrBuf = (stderrBuf + d.toString()).slice(-8192); });
    child.on('message', (msg) => {
      if (msg?.type === 'READY') {
        clearTimeout(timeout);
        resolve({ child, port: msg.port });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Backend worker exited prematurely with code ${code}: ${stderrBuf.slice(-400)}`));
    });
  });
}

async function stopAndAwaitChildren(children) {
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill('SIGTERM'); } catch {
      clearTimeout(timer);
      resolve();
    }
  })));
}

async function timedJsonFetch(url, options, timeoutMs) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    const elapsed = performance.now() - started;
    return { ok: res.ok, status: res.status, body, text, elapsed, timedOut: false };
  } catch (err) {
    const elapsed = performance.now() - started;
    return {
      ok: false,
      status: 0,
      body: null,
      text: '',
      elapsed,
      timedOut: err?.name === 'AbortError',
      error: err?.message || 'FETCH_ERROR'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPgPostgrestConsistency(sql, projectId) {
  const baseUrl = process.env.TEST_SUPABASE_URL.replace(/\/$/, '');
  const key = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || process.env.TEST_SUPABASE_KEY;
  const res = await fetch(`${baseUrl}/rest/v1/projects?id=eq.${projectId}&select=id,name`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` }
  });
  if (!res.ok) {
    throw new Error(`PostgREST consistency check failed with HTTP ${res.status}`);
  }
  const rows = await res.json();
  const [{ c: pgCount }] = await sql`SELECT COUNT(*)::int AS c FROM public.projects WHERE id = ${projectId}`;
  if (!Array.isArray(rows) || rows.length !== pgCount) {
    throw new Error(`PostgreSQL (${pgCount}) and PostgREST (${rows?.length}) see different data for project ${projectId}`);
  }
}

export async function seedSyntheticDataset(sql, runId, config, tracker) {
  tracker.sectionIds ||= [];
  tracker.floorIds ||= [];
  tracker.salesPlanIds ||= [];
  tracker.scheduleIds ||= [];
  tracker.paymentIds ||= [];
  tracker.dictionaryIds ||= [];
  tracker.assignHistoryIds ||= [];

  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);

  for (let i = 0; i < config.projectsCount; i += 1) {
    const [p] = await sql`
      INSERT INTO public.projects (name, code, developer_name, address, created_at, updated_at)
      VALUES (
        ${`GAP09_LOAD_${runId}_Project_${i + 1}`},
        ${`G09-${runId}-${i + 1}`},
        'Tozon Synthetic Dev',
        ${`Synthetic Address #${i + 1}`},
        ${nowIso},
        ${nowIso}
      )
      RETURNING id
    `;
    tracker.projectIds.push(Number(p.id));
  }
  if (tracker.projectIds.length !== config.projectsCount) {
    throw new Error(`PREFLIGHT_FAIL: Expected ${config.projectsCount} projects, inserted ${tracker.projectIds.length}`);
  }

  await verifyPgPostgrestConsistency(sql, tracker.projectIds[0]);

  for (let i = 0; i < tracker.projectIds.length; i += 1) {
    const pid = tracker.projectIds[i];
    const [b] = await sql`
      INSERT INTO public.buildings (project_id, name, code, created_at, updated_at)
      VALUES (${pid}, ${`GAP09_${runId}_B_${i + 1}`}, ${`B-${runId}-${i + 1}`}, ${nowIso}, ${nowIso})
      RETURNING id
    `;
    tracker.buildingIds.push(Number(b.id));

    const [s] = await sql`
      INSERT INTO public.sections (building_id, name, code, created_at, updated_at)
      VALUES (${b.id}, ${`GAP09_${runId}_S_${i + 1}`}, ${`S-${runId}-${i + 1}`}, ${nowIso}, ${nowIso})
      RETURNING id
    `;
    tracker.sectionIds.push(Number(s.id));

    const [f] = await sql`
      INSERT INTO public.floors (section_id, floor_number, name, created_at, updated_at)
      VALUES (${s.id}, 1, 'Floor 1', ${nowIso}, ${nowIso})
      RETURNING id
    `;
    tracker.floorIds.push(Number(f.id));
  }

  await sql`
    INSERT INTO public.crm_roles (code, name, is_system)
    VALUES
      ('ADMIN', 'Admin', true),
      ('DIRECTOR', 'Director', true),
      ('SALES_MANAGER', 'Sales Manager', true)
    ON CONFLICT (code) DO NOTHING
  `;

  const passwordHash = '$2b$10$gap09syntheticplaceholderhash000000000000000000000000';
  for (let i = 0; i < config.managersCount; i += 1) {
    const role = i === 0 ? 'ADMIN' : (i === 1 ? 'DIRECTOR' : 'SALES_MANAGER');
    const allProjects = i < 2;
    const email = `gap09_${runId}_u${i + 1}@example.test`;
    const [u] = await sql`
      INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, created_at, updated_at)
      VALUES (
        ${`GAP09_${runId}_User_${i + 1}`},
        ${email},
        ${passwordHash},
        ${role},
        1,
        ${role === 'SALES_MANAGER'},
        ${allProjects},
        ${nowIso},
        ${nowIso}
      )
      RETURNING id, role, all_projects_access
    `;
    const assignedProjectId = tracker.projectIds[i % tracker.projectIds.length];
    if (!allProjects) {
      await sql`
        INSERT INTO public.user_project_access (user_id, project_id, can_view)
        VALUES (${u.id}, ${assignedProjectId}, TRUE)
        ON CONFLICT (user_id, project_id) DO UPDATE SET can_view = TRUE
      `;
    }
    tracker.managerUsers.push({
      id: Number(u.id),
      role: u.role,
      allProjects,
      allowedProjectId: assignedProjectId
    });
  }
  if (tracker.managerUsers.length !== config.managersCount) {
    throw new Error(`PREFLIGHT_FAIL: Expected ${config.managersCount} users, inserted ${tracker.managerUsers.length}`);
  }

  for (const pid of tracker.projectIds) {
    await sql`
      INSERT INTO public.lead_distribution_settings (
        project_id, enabled, algorithm, max_open_leads_per_rep, working_hours_only, pool_worker_enabled, updated_at
      )
      VALUES (${pid}, TRUE, 'LEAST_LOADED', ${config.managerCapacity}, FALSE, TRUE, NOW())
      ON CONFLICT (project_id) WHERE project_id IS NOT NULL
      DO UPDATE SET
        enabled = TRUE,
        max_open_leads_per_rep = EXCLUDED.max_open_leads_per_rep,
        working_hours_only = FALSE,
        pool_worker_enabled = TRUE,
        updated_at = NOW()
    `;
  }

  const salesReps = tracker.managerUsers.filter((u) => u.role === 'SALES_MANAGER');
  const periodStr = nowIso.slice(0, 7);
  // Seed >= 6 sales_plans (2x of 3 production rows)
  const planRows = [
    ...tracker.projectIds.map((pid) => ({
      period: periodStr,
      scope_type: 'PROJECT',
      project_id: pid,
      manager_id: null,
      building_id: null,
      target_deals_count: 10,
      target_volume_minor: 500000000,
      currency: 'USD',
      status: 'APPROVED',
      created_by: tracker.managerUsers[0].id
    })),
    ...salesReps.slice(0, Math.max(2, 6 - tracker.projectIds.length)).map((rep) => ({
      period: periodStr,
      scope_type: 'MANAGER',
      project_id: null,
      manager_id: rep.id,
      building_id: null,
      target_deals_count: 5,
      target_volume_minor: 250000000,
      currency: 'USD',
      status: 'APPROVED',
      created_by: tracker.managerUsers[0].id
    }))
  ];
  const insPlans = await sql`
    INSERT INTO public.sales_plans ${sql(planRows, 'period', 'scope_type', 'project_id', 'manager_id', 'building_id', 'target_deals_count', 'target_volume_minor', 'currency', 'status', 'created_by')}
    RETURNING id
  `;
  for (const sp of insPlans) tracker.salesPlanIds.push(Number(sp.id));

  const stageCodes = CANONICAL_STAGES.map((s) => s.code);
  const legacyStatusMap = Object.fromEntries(CANONICAL_STAGES.map((s) => [s.code, s.legacyStatus]));

  const batchSize = 250;
  const signedLeadsMeta = [];
  for (let offset = 0; offset < config.totalLeads; offset += batchSize) {
    const count = Math.min(batchSize, config.totalLeads - offset);
    const rows = [];
    for (let k = 0; k < count; k += 1) {
      const idx = offset + k;
      const stage = idx < Math.floor(config.totalLeads * 0.45)
        ? stageCodes[idx % 3]
        : stageCodes[idx % stageCodes.length];
      const projectId = tracker.projectIds[idx % tracker.projectIds.length];
      const rep = (idx % 7 === 0 && stage !== 'SIGNED') ? null : salesReps[idx % salesReps.length];
      rows.push({
        full_name: `GAP09_${runId}_Lead_${idx + 1}`,
        phone: `+992990${String(idx).padStart(6, '0')}`,
        source: idx % 2 === 0 ? 'INSTAGRAM' : 'WEBSITE',
        status: legacyStatusMap[stage],
        stage,
        interested_project_id: projectId,
        responsible_user_id: rep ? rep.id : null,
        lost_reason: stage === 'LOST' ? 'PRICE' : null,
        notes: `Synthetic load record ${runId} #${idx + 1}`,
        created_at: nowIso,
        updated_at: nowIso
      });
    }
    const inserted = await sql`
      INSERT INTO public.leads ${sql(rows, 'full_name', 'phone', 'source', 'status', 'stage', 'interested_project_id', 'responsible_user_id', 'lost_reason', 'notes', 'created_at', 'updated_at')}
      RETURNING id, stage, interested_project_id, responsible_user_id
    `;
    for (const r of inserted) {
      const lid = Number(r.id);
      tracker.leadIds.push(lid);
      if (r.stage === 'SIGNED') {
        signedLeadsMeta.push({
          leadId: lid,
          projectId: Number(r.interested_project_id),
          userId: Number(r.responsible_user_id || salesReps[0].id)
        });
      }
    }
  }
  if (tracker.leadIds.length !== config.totalLeads) {
    throw new Error(`PREFLIGHT_FAIL: Expected ${config.totalLeads} leads, inserted ${tracker.leadIds.length}`);
  }

  // Confirm SIGNED leads (and reach >= 216 deals when totalLeads >= 216) via floor_id -> units -> deals -> schedules -> payments
  const [desk] = await sql`
    INSERT INTO public.dictionaries (type, name, code, is_active)
    VALUES ('CASH_DESK', ${`GAP09_${runId}_Desk`}, ${`DESK_${runId}`}, true)
    RETURNING id
  `;
  tracker.dictionaryIds.push(desk.id);

  let vgDeskId = null;
  if (tracker.projectIds.includes(4)) {
    const vgUuid = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2';
    const [existingVg] = await sql`SELECT id FROM public.dictionaries WHERE id = ${vgUuid}::uuid`;
    if (existingVg) {
      vgDeskId = existingVg.id;
    } else {
      const [insertedVg] = await sql`
        INSERT INTO public.dictionaries (id, type, name, code, is_active)
        VALUES (${vgUuid}::uuid, 'CASH_DESK', ${`GAP09_${runId}_VG_Desk`}, ${`VG_DESK_${runId}`}, true)
        RETURNING id
      `;
      vgDeskId = insertedVg.id;
      tracker.dictionaryIds.push(insertedVg.id);
    }
  }

  const targetDealsCount = config.totalLeads >= 216 ? Math.max(signedLeadsMeta.length, 216) : signedLeadsMeta.length;
  const dealMeta = [...signedLeadsMeta];
  if (dealMeta.length < targetDealsCount) {
    const signedSet = new Set(signedLeadsMeta.map((m) => m.leadId));
    for (const lid of tracker.leadIds) {
      if (dealMeta.length >= targetDealsCount) break;
      if (signedSet.has(lid)) continue;
      dealMeta.push({ leadId: lid, projectId: tracker.projectIds[lid % tracker.projectIds.length], userId: salesReps[lid % salesReps.length].id, isDraft: true });
    }
  }

  for (let i = 0; i < dealMeta.length; i += 1) {
    const m = dealMeta[i];
    const pIdx = Math.max(0, tracker.projectIds.indexOf(m.projectId));
    const floorId = tracker.floorIds[pIdx];
    const [unit] = await sql`
      INSERT INTO public.units (floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, status, created_at, updated_at)
      VALUES (${floorId}, ${`G09-${runId}-${i + 1}`}, 2, 6500, 1000000, ${m.isDraft ? 'RESERVED' : 'SOLD'}, ${nowIso}, ${nowIso})
      RETURNING id
    `;
    tracker.unitIds.push(Number(unit.id));
    const [deal] = await sql`
      INSERT INTO public.deals (
        contract_number, lead_id, unit_id, responsible_user_id,
        status, payment_type, currency, base_price_minor, discount_minor, final_price_minor,
        down_payment_minor, installment_months, deal_date, signed_at, created_at, updated_at
      ) VALUES (
        ${`G09-${runId}-${i + 1}`}, ${m.leadId}, ${unit.id}, ${m.userId},
        ${m.isDraft ? 'DRAFT' : 'SIGNED'}, 'INSTALLMENT', 'TJS', 50000000, 0, 50000000,
        10000000, 2, ${todayStr}, ${m.isDraft ? null : nowIso}, ${nowIso}, ${nowIso}
      )
      RETURNING id
    `;
    tracker.dealIds.push(Number(deal.id));

    if (i < 10) {
      const dueDateStr = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      const [sched] = await sql`
        INSERT INTO public.deal_payment_schedules (deal_id, payment_number, due_date, amount_minor, paid_amount_minor, status, created_at, updated_at)
        VALUES (${deal.id}, 1, ${dueDateStr}, 20000000, 0, 'UPCOMING', ${nowIso}, ${nowIso})
        RETURNING id
      `;
      tracker.scheduleIds.push(Number(sched.id));
      const cashDeskForPayment = m.projectId === 4 && vgDeskId ? vgDeskId : desk.id;
      const [pay] = await sql`
        INSERT INTO public.payments (
          deal_id, schedule_id, amount_minor, currency, payment_date, method, status,
          created_by_user_id, cash_desk_id, operation_type, settlement_method, reference, created_at
        ) VALUES (
          ${deal.id}, ${sched.id}, 10000000, 'TJS', ${todayStr}, 'CASH', 'ACTIVE',
          ${tracker.managerUsers[0].id}, ${cashDeskForPayment}, 'INCOME', 'CASH', ${`REF-${runId}-${i + 1}`}, ${nowIso}
        )
        RETURNING id
      `;
      tracker.paymentIds.push(Number(pay.id));
    }
  }

  // Seed tasks (>= 124), lead_assignment_history (>= 4), lead_communications, lead_stage_history, user_notifications (>= 2408 when >= 200 leads)
  const sampleLeadIds = tracker.leadIds.slice(0, Math.min(tracker.leadIds.length, 250));
  if (sampleLeadIds.length > 0) {
    const taskDueAt = new Date(Date.now() + 86400000);
    const taskDueDate = taskDueAt.toISOString().slice(0, 10);
    const taskRows = sampleLeadIds.map((lid, idx) => ({
      lead_id: lid,
      assigned_user_id: salesReps[idx % salesReps.length].id,
      created_by: tracker.managerUsers[0].id,
      type: 'CALL',
      priority: 'NORMAL',
      title: `GAP09_${runId}_Task_${idx + 1}`,
      due_date: taskDueDate,
      due_at: taskDueAt,
      status: 'OPEN'
    }));
    const insTasks = await sql`
      INSERT INTO public.tasks ${sql(taskRows, 'lead_id', 'assigned_user_id', 'created_by', 'type', 'priority', 'title', 'due_date', 'due_at', 'status')}
      RETURNING id
    `;
    for (const t of insTasks) tracker.taskIds.push(Number(t.id));

    const assignHistRows = sampleLeadIds.slice(0, Math.min(10, sampleLeadIds.length)).map((lid, idx) => ({
      lead_id: lid,
      from_user_id: null,
      to_user_id: salesReps[idx % salesReps.length].id,
      assigned_by_user_id: tracker.managerUsers[0].id,
      assignment_type: 'AUTO',
      reason: `GAP09_${runId}_Assign_${idx + 1}`
    }));
    const insAssign = await sql`
      INSERT INTO public.lead_assignment_history ${sql(assignHistRows, 'lead_id', 'from_user_id', 'to_user_id', 'assigned_by_user_id', 'assignment_type', 'reason')}
      RETURNING id
    `;
    for (const ah of insAssign) tracker.assignHistoryIds.push(Number(ah.id));

    const commRows = sampleLeadIds.slice(0, 120).map((lid, idx) => ({
      lead_id: lid,
      actor_user_id: salesReps[idx % salesReps.length].id,
      channel: 'CALL',
      direction: 'INBOUND',
      event_type: 'CONNECTED_CALL',
      is_manual: true,
      project_id: tracker.projectIds[idx % tracker.projectIds.length],
      outcome: 'INTERESTED',
      notes: `GAP09_${runId}_Comm_${idx + 1}`,
      idempotency_key: `gap09-comm-${runId}-${idx}`
    }));
    const insComms = await sql`
      INSERT INTO public.lead_communications ${sql(commRows, 'lead_id', 'actor_user_id', 'channel', 'direction', 'event_type', 'is_manual', 'project_id', 'outcome', 'notes', 'idempotency_key')}
      RETURNING id
    `;
    for (const c of insComms) tracker.commIds.push(Number(c.id));

    const histRows = sampleLeadIds.slice(0, 120).map((lid, idx) => ({
      lead_id: lid,
      from_stage: 'NEW',
      to_stage: 'IN_PROGRESS',
      actor_user_id: salesReps[idx % salesReps.length].id,
      reason: `GAP09_${runId}_Hist_${idx + 1}`
    }));
    const insHist = await sql`
      INSERT INTO public.lead_stage_history ${sql(histRows, 'lead_id', 'from_stage', 'to_stage', 'actor_user_id', 'reason')}
      RETURNING id
    `;
    for (const h of insHist) tracker.stageHistoryIds.push(Number(h.id));
  }

  if (config.totalLeads >= 200 && config.seedNotifications2x !== false) {
    const notifTarget = 2408;
    const notifBatch = 500;
    for (let offset = 0; offset < notifTarget; offset += notifBatch) {
      const count = Math.min(notifBatch, notifTarget - offset);
      const nRows = Array.from({ length: count }, (_, k) => {
        const idx = offset + k;
        const uid = tracker.managerUsers[idx % tracker.managerUsers.length].id;
        const lid = tracker.leadIds[idx % tracker.leadIds.length];
        return {
          user_id: uid,
          type: 'SYSTEM',
          event_type: 'LOAD_SYNTHETIC',
          title: `Synthetic Notif ${idx + 1}`,
          message: `Synthetic 2x profile notification ${runId} #${idx + 1}`,
          entity_type: 'lead',
          entity_id: lid,
          dedupe_key: `gap09-notif-${runId}-${idx}`
        };
      });
      await sql`
        INSERT INTO public.user_notifications ${sql(nRows, 'user_id', 'type', 'event_type', 'title', 'message', 'entity_type', 'entity_id', 'dedupe_key')}
      `;
    }
  }

  // Verify SQL trigger actually created PENDING rows in `public.crm_event_outbox`
  const [{ c: triggerOutboxCount }] = await sql`
    SELECT COUNT(*)::int AS c FROM public.crm_event_outbox
    WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${tracker.leadIds.map(String)})
  `;
  if (triggerOutboxCount === 0) {
    throw new Error('PREFLIGHT_FAIL: SQL triggers did not enqueue any rows in public.crm_event_outbox');
  }
}

export async function cleanupSyntheticDataset(sql, runId, tracker) {
  const cleanupErrors = [];
  const runStep = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      cleanupErrors.push(`${label}: ${err?.message || String(err)}`);
    }
  };

  let webhookRows = [];
  try {
    webhookRows = await sql`SELECT id FROM public.leads WHERE full_name LIKE ${`GAP09_${runId}_%`}`;
  } catch (err) {
    cleanupErrors.push(`select_webhook_leads: ${err?.message || String(err)}`);
  }

  const allLeadIds = Array.from(new Set([
    ...tracker.leadIds,
    ...webhookRows.map((r) => Number(r.id))
  ]));
  const allLeadIdStrs = allLeadIds.map(String);
  const userIds = tracker.managerUsers.map((u) => u.id);

  if (allLeadIds.length || userIds.length) {
    await runStep('delete_notifications', () => sql`
      DELETE FROM public.user_notifications
      WHERE (${allLeadIds.length > 0} AND entity_type = 'lead' AND entity_id = ANY(${allLeadIds.length ? allLeadIds : [-1]}))
         OR (${userIds.length > 0} AND user_id = ANY(${userIds.length ? userIds : [-1]}))
    `);
  }

  if (allLeadIds.length) {
    await runStep('delete_outbox', () => sql`
      DELETE FROM public.crm_event_outbox
      WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${allLeadIdStrs})
    `);
    await runStep('delete_automation_exec', () => sql`DELETE FROM public.crm_automation_executions WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_payments', () => sql`
      DELETE FROM public.payments
      WHERE deal_id IN (SELECT id FROM public.deals WHERE lead_id = ANY(${allLeadIds}))
    `);
    await runStep('delete_schedules', () => sql`
      DELETE FROM public.deal_payment_schedules
      WHERE deal_id IN (SELECT id FROM public.deals WHERE lead_id = ANY(${allLeadIds}))
    `);
    await runStep('delete_deals', () => sql`DELETE FROM public.deals WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_tasks', () => sql`DELETE FROM public.tasks WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_comms', () => sql`DELETE FROM public.lead_communications WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_stage_history', () => sql`DELETE FROM public.lead_stage_history WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_assign_history', () => sql`DELETE FROM public.lead_assignment_history WHERE lead_id = ANY(${allLeadIds})`);
    await runStep('delete_leads', () => sql`DELETE FROM public.leads WHERE id = ANY(${allLeadIds})`);
  }
  if (tracker.salesPlanIds?.length) {
    await runStep('delete_sales_plans', () => sql`DELETE FROM public.sales_plans WHERE id = ANY(${tracker.salesPlanIds})`);
  }
  if (tracker.unitIds.length) {
    await runStep('delete_units', () => sql`DELETE FROM public.units WHERE id = ANY(${tracker.unitIds})`);
  }
  if (tracker.floorIds?.length) {
    await runStep('delete_floors', () => sql`DELETE FROM public.floors WHERE id = ANY(${tracker.floorIds})`);
  }
  if (tracker.sectionIds?.length) {
    await runStep('delete_sections', () => sql`DELETE FROM public.sections WHERE id = ANY(${tracker.sectionIds})`);
  }
  if (tracker.buildingIds.length) {
    await runStep('delete_buildings', () => sql`DELETE FROM public.buildings WHERE id = ANY(${tracker.buildingIds})`);
  }
  if (userIds.length) {
    await runStep('delete_user_project_access', () => sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${userIds})`);
    await runStep('delete_users', () => sql`DELETE FROM public.users WHERE id = ANY(${userIds})`);
  }
  if (tracker.projectIds.length) {
    await runStep('delete_dist_settings', () => sql`DELETE FROM public.lead_distribution_settings WHERE project_id = ANY(${tracker.projectIds})`);
    await runStep('delete_projects', () => sql`DELETE FROM public.projects WHERE id = ANY(${tracker.projectIds})`);
  }
  if (tracker.dictionaryIds?.length) {
    await runStep('delete_dictionaries', () => sql`DELETE FROM public.dictionaries WHERE id = ANY(${tracker.dictionaryIds})`);
  }
  return cleanupErrors;
}

async function runContractPreflight({ sql, baseUrl, tokens, tracker, webhookSecret, timeoutMs, runId }) {
  const adminUser = tracker.managerUsers.find((u) => u.role === 'ADMIN');
  const headers = { Authorization: `Bearer ${tokens.get(adminUser.id)}`, 'Content-Type': 'application/json' };

  const assertOk = (step, res) => {
    if (!res.ok || res.body?.status !== 'success') {
      throw new Error(`PREFLIGHT_FAIL [${step}]: HTTP ${res.status} (${res.error || res.body?.message || 'invalid response'})`);
    }
  };

  // 1. Read endpoints contract check
  const listRes = await timedJsonFetch(`${baseUrl}/api/leads?limit=5`, { headers }, timeoutMs);
  assertOk('GET /api/leads', listRes);
  if (!Array.isArray(listRes.body?.data?.leads)) throw new Error('PREFLIGHT_FAIL [GET /api/leads]: missing data.leads');

  if (listRes.body?.data?.nextCursor) {
    const p2Res = await timedJsonFetch(`${baseUrl}/api/leads?limit=5&cursor=${encodeURIComponent(listRes.body.data.nextCursor)}`, { headers }, timeoutMs);
    assertOk('GET /api/leads (nextCursor)', p2Res);
  }

  const filtRes = await timedJsonFetch(`${baseUrl}/api/leads?stage=NEW&projectId=${tracker.projectIds[0]}&limit=5`, { headers }, timeoutMs);
  assertOk('GET /api/leads (filtered)', filtRes);

  const boardRes = await timedJsonFetch(`${baseUrl}/api/leads/board?perStageLimit=5`, { headers }, timeoutMs);
  assertOk('GET /api/leads/board', boardRes);

  const cardRes = await timedJsonFetch(`${baseUrl}/api/leads/${tracker.leadIds[0]}`, { headers }, timeoutMs);
  assertOk('GET /api/leads/:id', cardRes);

  const statsRes = await timedJsonFetch(`${baseUrl}/api/leads/stats`, { headers }, timeoutMs);
  assertOk('GET /api/leads/stats', statsRes);

  const perfRes = await timedJsonFetch(`${baseUrl}/api/leads/performance`, { headers }, timeoutMs);
  assertOk('GET /api/leads/performance', perfRes);

  const updRes = await timedJsonFetch(`${baseUrl}/api/leads/updates?since=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`, { headers }, timeoutMs);
  assertOk('GET /api/leads/updates', updRes);

  const whRes = await timedJsonFetch(`${baseUrl}/api/leads/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
    body: JSON.stringify({
      full_name: `GAP09_${runId}_PREFLIGHT_WH`,
      phone: '+992998000001',
      source: 'INSTAGRAM',
      idempotency_key: `gap09-pf-${runId}`
    })
  }, timeoutMs);
  assertOk('POST /api/leads/webhook', whRes);

  const expRes = await timedJsonFetch(`${baseUrl}/api/leads/export?format=csv`, { headers }, timeoutMs);
  if (!expRes.ok) throw new Error(`PREFLIGHT_FAIL [GET /api/leads/export]: HTTP ${expRes.status}`);

  // 2. One cycle of distribution + outbox with real effect check
  const distRes = await timedJsonFetch(
    `${baseUrl}/api/leads/distribution/pool-run-once`,
    { method: 'POST', headers, body: JSON.stringify({ ignore_enabled: true, batch_size: 10 }) },
    timeoutMs
  );
  assertOk('POST /api/leads/distribution/pool-run-once', distRes);

  const outboxRes = await timedJsonFetch(
    `${baseUrl}/api/outbox/run-once`,
    { method: 'POST', headers, body: JSON.stringify({ ignore_enabled: true, batch_size: 10 }) },
    timeoutMs
  );
  assertOk('POST /api/outbox/run-once', outboxRes);
  const parsedOutbox = parseOutboxRunOnceResult(outboxRes.body);
  if (parsedOutbox.skipped || parsedOutbox.done <= 0) {
    throw new Error(`PREFLIGHT_FAIL [POST /api/outbox/run-once]: expected done > 0 and skipped=false, got ${JSON.stringify(parsedOutbox)}`);
  }

  const [{ c: doneInDb }] = await sql`
    SELECT COUNT(*)::int AS c FROM public.crm_event_outbox
    WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${tracker.leadIds.map(String)}) AND status = 'DONE'
  `;
  if (doneInDb <= 0) {
    throw new Error('PREFLIGHT_FAIL [outbox DB]: no DONE rows found in crm_event_outbox after run-once');
  }
}

function makeMetricsBucket() {
  const bucket = {};
  for (const key of MANDATORY_METRIC_KEYS) {
    bucket[key] = { samples: [], errors: 0, timeouts: 0 };
  }
  return bucket;
}

function recordResult(bucket, key, res) {
  if (!res.ok) {
    bucket[key].errors += 1;
    if (res.timedOut) bucket[key].timeouts += 1;
    return;
  }
  bucket[key].samples.push(res.elapsed);
}

async function runPhase({ durationMs, sessions, baseUrls, tokens, tracker, webhookSecret, timeoutMs, runId }) {
  const bucket = makeMetricsBucket();
  const phaseStart = performance.now();
  const deadline = phaseStart + durationMs;
  let seq = 0;
  let accessViolations = 0;
  let webhookResponseMismatches = 0;
  let distributionAssignedCount = 0;
  let outboxDoneCount = 0;

  const sampleCardLeadIds = tracker.leadIds.slice(0, 20);

  const sessionWorkers = Array.from({ length: sessions }, async (_, sessionIdx) => {
    const user = tracker.managerUsers[sessionIdx % tracker.managerUsers.length];
    const token = tokens.get(user.id);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    while (performance.now() < deadline) {
      const opIdx = seq++;
      const baseA = baseUrls[opIdx % baseUrls.length];
      const baseB = baseUrls[(opIdx + 1) % baseUrls.length];

      // 1. List page 1 + nextCursor
      const listRes = await timedJsonFetch(`${baseA}/api/leads?limit=25`, { headers }, timeoutMs);
      recordResult(bucket, 'leads_list_page1', listRes);
      if (listRes.ok && !user.allProjects && Array.isArray(listRes.body?.data?.leads)) {
        if (listRes.body.data.leads.some((l) => Number(l.interested_project_id) !== user.allowedProjectId)) {
          accessViolations += 1;
        }
      }
      const nextCursor = listRes.body?.data?.nextCursor;
      if (nextCursor) {
        const page2Res = await timedJsonFetch(
          `${baseB}/api/leads?limit=25&cursor=${encodeURIComponent(nextCursor)}`,
          { headers },
          timeoutMs
        );
        recordResult(bucket, 'leads_list_next_cursor', page2Res);
        if (page2Res.ok && !user.allProjects && Array.isArray(page2Res.body?.data?.leads)) {
          if (page2Res.body.data.leads.some((l) => Number(l.interested_project_id) !== user.allowedProjectId)) {
            accessViolations += 1;
          }
        }
      }

      // 2. Filtered list
      const filtRes = await timedJsonFetch(
        `${baseA}/api/leads?stage=NEW&projectId=${user.allowedProjectId}&limit=25`,
        { headers },
        timeoutMs
      );
      recordResult(bucket, 'leads_list_filtered', filtRes);

      // 3. Board + per-column load-more
      const boardRes = await timedJsonFetch(`${baseA}/api/leads/board?perStageLimit=20`, { headers }, timeoutMs);
      recordResult(bucket, 'leads_board', boardRes);
      const cols = boardRes.body?.data?.boardColumns || {};
      if (boardRes.ok && !user.allProjects) {
        for (const col of Object.values(cols)) {
          if ((col?.leads || []).some((l) => Number(l.interested_project_id) !== user.allowedProjectId)) {
            accessViolations += 1;
          }
        }
      }
      const colEntry = Object.entries(cols).find(([, c]) => Boolean(c?.nextCursor));
      if (colEntry) {
        const [stageCode, colData] = colEntry;
        const colMoreRes = await timedJsonFetch(
          `${baseB}/api/leads?stage=${encodeURIComponent(stageCode)}&cursor=${encodeURIComponent(colData.nextCursor)}&limit=20`,
          { headers },
          timeoutMs
        );
        recordResult(bucket, 'leads_board_column_more', colMoreRes);
      }

      // 4. Card detail
      if (user.allProjects && sampleCardLeadIds.length > 0) {
        const cardId = sampleCardLeadIds[opIdx % sampleCardLeadIds.length];
        const cardRes = await timedJsonFetch(`${baseA}/api/leads/${cardId}`, { headers }, timeoutMs);
        recordResult(bucket, 'lead_card_detail', cardRes);
      }

      // 5. Counters & analytics separately
      const statsRes = await timedJsonFetch(`${baseA}/api/leads/stats`, { headers }, timeoutMs);
      recordResult(bucket, 'leads_stats', statsRes);
      if (opIdx % 4 === 0) {
        const perfRes = await timedJsonFetch(`${baseB}/api/leads/performance`, { headers }, timeoutMs);
        recordResult(bucket, 'leads_performance', perfRes);
      }

      // 6. A -> B updates propagation
      if (sessionIdx === 0 && opIdx % 3 === 0) {
        const sinceIso = new Date(Date.now() - 2000).toISOString();
        const createRes = await timedJsonFetch(
          `${baseUrls[0]}/api/leads`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              full_name: `GAP09_${runId}_UPD_${opIdx}`,
              phone: `+992992${String(opIdx).padStart(6, '0')}`,
              source: 'WEBSITE',
              interested_project_id: tracker.projectIds[0]
            })
          },
          timeoutMs
        );
        const createdId = Number(createRes.body?.data?.lead?.id || createRes.body?.data?.id || 0);
        if (createRes.ok && createdId > 0) {
          const tWrite = performance.now();
          let found = false;
          for (let attempt = 0; attempt < 15 && performance.now() < deadline + 2000; attempt += 1) {
            const updRes = await timedJsonFetch(
              `${baseUrls[1 % baseUrls.length]}/api/leads/updates?since=${encodeURIComponent(sinceIso)}`,
              { headers },
              timeoutMs
            );
            if (updRes.ok && Array.isArray(updRes.body?.data?.leads)) {
              if (updRes.body.data.leads.some((l) => Number(l.id) === createdId)) {
                bucket.updates_event_a_to_b.samples.push(performance.now() - tWrite);
                found = true;
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 100));
          }
          if (!found) bucket.updates_event_a_to_b.errors += 1;
        }
      }

      // 7. Webhook -> DB + duplicate check across both processes
      if (sessionIdx === 0 && opIdx % 3 === 1) {
        const idemKey = `gap09-wh-${runId}-${opIdx}`;
        const whPayload = JSON.stringify({
          full_name: `GAP09_${runId}_WH_${opIdx}`,
          phone: `+992991${String(opIdx).padStart(6, '0')}`,
          source: 'INSTAGRAM',
          idempotency_key: idemKey
        });
        const wh1 = await timedJsonFetch(
          `${baseUrls[0]}/api/leads/webhook`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret }, body: whPayload },
          timeoutMs
        );
        recordResult(bucket, 'webhook_to_db', wh1);
        const wh2 = await timedJsonFetch(
          `${baseUrls[1 % baseUrls.length]}/api/leads/webhook`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret }, body: whPayload },
          timeoutMs
        );
        if (!wh1.ok || !wh2.ok || wh2.body?.data?.duplicate !== true || Number(wh1.body?.data?.leadId) !== Number(wh2.body?.data?.leadId)) {
          webhookResponseMismatches += 1;
        }
      }

      // 8. Distribution & Outbox with real `ignore_enabled: true` & `{ claimed, done, ... }`
      if (user.role === 'ADMIN' && opIdx % 4 === 0) {
        const distRes = await timedJsonFetch(
          `${baseA}/api/leads/distribution/pool-run-once`,
          { method: 'POST', headers, body: JSON.stringify({ ignore_enabled: true, batch_size: 25 }) },
          timeoutMs
        );
        recordResult(bucket, 'distribution_pool_run_once', distRes);
        distributionAssignedCount += Number(distRes.body?.data?.assigned || distRes.body?.data?.processed || 0);

        const outboxRes = await timedJsonFetch(
          `${baseB}/api/outbox/run-once`,
          { method: 'POST', headers, body: JSON.stringify({ ignore_enabled: true, batch_size: 25 }) },
          timeoutMs
        );
        recordResult(bucket, 'outbox_run_once', outboxRes);
        const parsed = parseOutboxRunOnceResult(outboxRes.body);
        if (!parsed.skipped) {
          outboxDoneCount += parsed.done;
        }
      }

      // 9. Export measured separately
      if (sessionIdx === 1 && opIdx % 6 === 0) {
        const expRes = await timedJsonFetch(`${baseA}/api/leads/export?format=csv`, { headers }, timeoutMs);
        recordResult(bucket, 'export_separate', expRes);
      }
    }
  });

  await Promise.all(sessionWorkers);
  const actualDurationMs = performance.now() - phaseStart;
  const summary = {};
  for (const [k, v] of Object.entries(bucket)) {
    summary[k] = summarizeLatencies(v.samples, v.errors, v.timeouts, actualDurationMs);
  }
  return {
    summary,
    actualDurationMs: Number(actualDurationMs.toFixed(1)),
    accessViolations,
    webhookResponseMismatches,
    distributionAssignedCount,
    outboxDoneCount
  };
}

async function main() {
  if (process.argv.includes('--backend-worker')) {
    const portArg = Number(process.argv[process.argv.indexOf('--backend-worker') + 1] || 0);
    await runBackendWorkerProcess(
      portArg,
      process.env.JWT_SECRET || 'gap09-load-jwt-secret',
      process.env.WEBHOOK_SECRET || 'gap09-load-webhook-secret'
    );
    return;
  }

  let exitCode = 1;
  const config = parseLoadConfig();
  const safety = checkEnvironmentSafety();
  if (!safety.ok) {
    console.log(JSON.stringify({
      status: safety.status,
      reason: safety.reason,
      metadata: collectRuntimeMetadata(config)
    }, null, 2));
    process.exitCode = safety.exitCode;
    return;
  }

  const runId = crypto.randomBytes(4).toString('hex');
  const jwtSecret = process.env.JWT_SECRET || `gap09_jwt_${runId}`;
  const webhookSecret = process.env.WEBHOOK_SECRET || `gap09_wh_${runId}`;
  const sql = postgres(process.env.TEST_DATABASE_URL, {
    max: 6,
    connection: { statement_timeout: 20000, lock_timeout: 8000 }
  });

  const children = [];
  const tracker = {
    projectIds: [],
    buildingIds: [],
    unitIds: [],
    dealIds: [],
    managerUsers: [],
    leadIds: [],
    taskIds: [],
    commIds: [],
    stageHistoryIds: []
  };
  let cleanupDone = false;
  const cleanupErrors = [];

  try {
    await seedSyntheticDataset(sql, runId, config, tracker);
    const tokens = new Map();
    for (const u of tracker.managerUsers) {
      tokens.set(u.id, jwt.sign({ id: u.id, role: u.role }, jwtSecret, { expiresIn: '1h' }));
    }

    const basePort = 39100 + (process.pid % 1000);
    const baseUrls = [];
    for (let i = 0; i < config.backendProcesses; i += 1) {
      const worker = await spawnBackendProcess(basePort + i, {
        NODE_ENV: 'test',
        JWT_SECRET: jwtSecret,
        WEBHOOK_SECRET: webhookSecret,
        TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
        TEST_SUPABASE_URL: process.env.TEST_SUPABASE_URL,
        TEST_SUPABASE_KEY: process.env.TEST_SUPABASE_KEY || process.env.TEST_SUPABASE_SERVICE_ROLE_KEY,
        TEST_SUPABASE_SERVICE_ROLE_KEY: process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || process.env.TEST_SUPABASE_KEY
      });
      children.push(worker.child);
      baseUrls.push(`http://127.0.0.1:${worker.port}`);
    }

    // Pre-load full contract check across all endpoints, distribution & outbox
    await runContractPreflight({
      sql,
      baseUrl: baseUrls[0],
      tokens,
      tracker,
      webhookSecret,
      timeoutMs: config.requestTimeoutMs,
      runId
    });

    const warmup = await runPhase({
      durationMs: config.warmupMs,
      sessions: config.sessions,
      baseUrls,
      tokens,
      tracker,
      webhookSecret,
      timeoutMs: config.requestTimeoutMs,
      runId: `${runId}_w`
    });

    const measurement = await runPhase({
      durationMs: config.measureMs,
      sessions: config.sessions,
      baseUrls,
      tokens,
      tracker,
      webhookSecret,
      timeoutMs: config.requestTimeoutMs,
      runId: `${runId}_m`
    });

    const allLeadIdsRows = await sql`
      SELECT id FROM public.leads WHERE full_name LIKE ${`GAP09_${runId}_%`}
    `;
    const allLeadIds = Array.from(new Set([...tracker.leadIds, ...allLeadIdsRows.map((r) => Number(r.id))]));
    const allLeadIdStrs = allLeadIds.map(String);
    const userIds = tracker.managerUsers.map((u) => u.id);

    // Post-load DB invariants
    const [{ c: dupCount }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT phone FROM public.leads
        WHERE full_name LIKE ${`GAP09_${runId}_WH_%`}
        GROUP BY phone HAVING COUNT(*) > 1
      ) t
    `;

    const [{ c: capViolations }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT u.id, (
          SELECT COUNT(*)::int FROM public.leads l
          WHERE l.responsible_user_id = u.id
            AND l.archived_at IS NULL
            AND l.status <> 'LOST'
            AND COALESCE(l.stage, l.status) NOT IN ('LOST', 'SIGNED')
            AND NOT EXISTS (SELECT 1 FROM public.deals d WHERE d.lead_id = l.id AND d.status = 'SIGNED')
        ) AS open_count
        FROM public.users u
        WHERE u.id = ANY(${userIds})
          AND u.is_active = 1
          AND u.is_sales_rep IS TRUE
      ) t
      WHERE open_count > ${config.managerCapacity}
    `;

    const [{ c: outboxDupCount }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT idempotency_key FROM public.crm_event_outbox
        WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${allLeadIdStrs})
        GROUP BY idempotency_key HAVING COUNT(*) > 1
      ) t
    `;

    const [{ c: taskEffectDupCount }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT lead_id, rule_key, event_ref FROM public.tasks
        WHERE lead_id = ANY(${allLeadIds}) AND event_ref IS NOT NULL
        GROUP BY lead_id, rule_key, event_ref HAVING COUNT(*) > 1
      ) t
    `;

    const [{ c: notifDupCount }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT dedupe_key FROM public.user_notifications
        WHERE entity_type = 'lead' AND entity_id = ANY(${allLeadIds}) AND dedupe_key IS NOT NULL
        GROUP BY dedupe_key HAVING COUNT(*) > 1
      ) t
    `;

    const [{ c: autoExecDupCount }] = await sql`
      SELECT COUNT(*)::int AS c FROM (
        SELECT rule_id, event_key FROM public.crm_automation_executions
        WHERE lead_id = ANY(${allLeadIds})
        GROUP BY rule_id, event_key HAVING COUNT(*) > 1
      ) t
    `;

    const [{ c: outboxEffectsCreated }] = await sql`
      SELECT (
        (SELECT COUNT(*)::int FROM public.tasks WHERE lead_id = ANY(${allLeadIds}) AND event_ref IS NOT NULL) +
        (SELECT COUNT(*)::int FROM public.user_notifications WHERE entity_type = 'lead' AND entity_id = ANY(${allLeadIds})) +
        (SELECT COUNT(*)::int FROM public.crm_automation_executions WHERE lead_id = ANY(${allLeadIds})) +
        (SELECT COUNT(*)::int FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${allLeadIdStrs}) AND status = 'DONE')
      )::int AS c
    `;

    await stopAndAwaitChildren(children);
    cleanupErrors.push(...await cleanupSyntheticDataset(sql, runId, tracker));
    cleanupDone = true;

    const invariants = {
      duplicateWebhookLeads: dupCount,
      webhookResponseMismatches: warmup.webhookResponseMismatches + measurement.webhookResponseMismatches,
      accessViolations: warmup.accessViolations + measurement.accessViolations,
      capacityViolations: capViolations,
      outboxDuplicateEffects: outboxDupCount,
      taskEffectDuplicates: taskEffectDupCount,
      notificationDuplicates: notifDupCount,
      automationExecutionDuplicates: autoExecDupCount,
      distributionAssignedCount: warmup.distributionAssignedCount + measurement.distributionAssignedCount,
      outboxDoneCount: warmup.outboxDoneCount + measurement.outboxDoneCount,
      outboxEffectsCreated,
      cleanupErrors
    };

    const verdict = evaluateN02Pass(measurement.summary, invariants, config);
    const report = {
      status: verdict.acceptanceStatus,
      apiBenchmarkStatus: verdict.apiBenchmarkStatus,
      acceptanceStatus: verdict.acceptanceStatus,
      technicalPass: verdict.passed,
      verdict,
      invariants,
      metadata: collectRuntimeMetadata(config),
      warmup: { durationMs: warmup.actualDurationMs, metrics: warmup.summary },
      measurement: { durationMs: measurement.actualDurationMs, metrics: measurement.summary }
    };

    const jsonText = JSON.stringify(report, null, 2);
    if (config.outPath) writeFileSync(config.outPath, jsonText, 'utf8');
    console.log(jsonText);
    exitCode = verdict.passed ? 0 : 1;
  } finally {
    await stopAndAwaitChildren(children);
    if (!cleanupDone) {
      cleanupErrors.push(...await cleanupSyntheticDataset(sql, runId, tracker));
    }
    await sql.end({ timeout: 5 }).catch(() => {});
    process.exitCode = exitCode;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main().catch((err) => {
    console.error(JSON.stringify({ status: 'FAIL', error: err?.message || String(err) }));
    process.exitCode = 1;
  });
}
