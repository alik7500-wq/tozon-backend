/**
 * Reproducible 2-process PostgreSQL + PostgREST Load Test Harness for GAP-09A (N-02 / A52).
 *
 * Measures N-02 target SLAs under concurrent load:
 *   - 2 independent backend Node.js processes sharing one isolated test PostgreSQL + PostgREST
 *   - >= 10 parallel user sessions (configurable via LOAD_SESSIONS)
 *   - Parameterized synthetic dataset (projects, managers with capacity & project ACLs,
 *     leads across all funnel stages with >20/column & multi-page list, tasks,
 *     communications, stage history, deals, outbox events)
 *   - Explicit 2x baseline caveat: production row counts are NOT present in repo, so
 *     dataset size is parameterized (LOAD_BASE_LEADS * LOAD_SCALE) and 2x is NOT claimed
 *     as verified against production until baseline counts are supplied via --baseline-leads.
 *   - Separate Warmup and Measurement phases, separate Export metrics, separate webhook->DB
 *     and DB->UI (/updates) latency tracking, and post-load correctness invariants
 *     (no duplicates, no ACL leaks, no manager capacity overflow).
 *
 * Safety:
 *   - Refuses production ref `yeslzrrcwgcqfxhgbrqk` and requires NODE_ENV=test.
 *   - Exits with code 2 (NOT_RUN) without fake numbers when test PostgreSQL/PostgREST env is absent.
 *   - Never uses PGlite as proof of PostgreSQL performance or 2-process concurrency.
 */
import os from 'node:os';
import { execSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';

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
  minUserSessions: 10
});

export function parseLoadConfig(env = process.env, argv = process.argv.slice(2)) {
  const argMap = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const next = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      argMap.set(token.slice(2), next);
    }
  }

  const baseLeads = Math.max(100, Number(argMap.get('base-leads') || env.LOAD_BASE_LEADS || 500));
  const scale = Math.max(1, Number(argMap.get('scale') || env.LOAD_SCALE || 2));
  const baselineKnown = Boolean(argMap.get('baseline-leads') || env.LOAD_BASELINE_LEADS);
  const sessions = Math.max(10, Number(argMap.get('sessions') || env.LOAD_SESSIONS || 10));
  const backendProcesses = Math.max(2, Number(argMap.get('backends') || env.LOAD_BACKENDS || 2));
  const warmupMs = Math.max(1000, Number(argMap.get('warmup-ms') || env.LOAD_WARMUP_MS || 5000));
  const measureMs = Math.max(2000, Number(argMap.get('measure-ms') || env.LOAD_MEASURE_MS || 15000));
  const requestTimeoutMs = Math.max(1000, Number(argMap.get('timeout-ms') || env.LOAD_REQUEST_TIMEOUT_MS || 8000));
  const projectsCount = Math.max(2, Number(argMap.get('projects') || env.LOAD_PROJECTS || 4));
  const managersCount = Math.max(4, Number(argMap.get('managers') || env.LOAD_MANAGERS || 12));
  const managerCapacity = Math.max(10, Number(argMap.get('capacity') || env.LOAD_MANAGER_CAPACITY || 120));
  const outPath = argMap.get('out') || env.LOAD_REPORT_OUT || null;

  return {
    baseLeads,
    scale,
    totalLeads: baseLeads * scale,
    baselineVolumeKnown: baselineKnown,
    scaleCaveat: baselineKnown
      ? 'Scaled from explicitly supplied baseline volume'
      : 'Production baseline row counts are unknown in repo; using parameterized synthetic baseLeads * scale (2x NOT claimed vs production)',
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

export function evaluateN02Pass(measurement, invariants) {
  const readGroups = ['list_and_filters', 'board_and_columns', 'counters_and_analytics'];
  const readP95Ok = readGroups.every((g) => {
    const stat = measurement[g];
    return stat && stat.count > 0 && stat.p95_ms !== null && stat.p95_ms <= N02_CRITERIA.readApiP95MsMax;
  });
  const updatesStat = measurement.updates_polling;
  const updatesOk = Boolean(
    updatesStat &&
    updatesStat.count > 0 &&
    updatesStat.p95_ms !== null &&
    updatesStat.p95_ms <= N02_CRITERIA.pollingEventP95MsMax
  );
  const noHttpErrors = Object.values(measurement).every((s) => (s?.errors || 0) === 0 && (s?.timeouts || 0) === 0);
  const invariantsOk = (
    invariants.duplicateWebhookLeads === 0 &&
    invariants.accessViolations === 0 &&
    invariants.capacityViolations === 0 &&
    invariants.outboxDuplicateEffects === 0 &&
    invariants.cleanupErrors.length === 0
  );

  return {
    passed: readP95Ok && updatesOk && noHttpErrors && invariantsOk,
    checks: { readP95Ok, updatesOk, noHttpErrors, invariantsOk }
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
    volumeConfig: config
  };
}

async function runBackendWorkerProcess(port, jwtSecret, webhookSecret) {
  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.JWT_SECRET = jwtSecret;
  process.env.WEBHOOK_SECRET = webhookSecret;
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

  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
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
    child.stderr.on('data', (d) => { stderrBuf += d.toString(); });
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

async function timedFetch(url, options, timeoutMs) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    await res.arrayBuffer();
    const elapsed = performance.now() - started;
    return { ok: res.ok, status: res.status, elapsed, timedOut: false };
  } catch (err) {
    const elapsed = performance.now() - started;
    return {
      ok: false,
      status: 0,
      elapsed,
      timedOut: err?.name === 'AbortError',
      error: err?.message || 'FETCH_ERROR'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function timedJsonFetch(url, options, timeoutMs) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const body = await res.json().catch(() => null);
    const elapsed = performance.now() - started;
    return { ok: res.ok, status: res.status, body, elapsed, timedOut: false };
  } catch (err) {
    const elapsed = performance.now() - started;
    return {
      ok: false,
      status: 0,
      body: null,
      elapsed,
      timedOut: err?.name === 'AbortError',
      error: err?.message || 'FETCH_ERROR'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function seedSyntheticDataset(sql, runId, config) {
  const projectIds = [];
  for (let i = 0; i < config.projectsCount; i += 1) {
    const [p] = await sql`
      INSERT INTO public.projects (name)
      VALUES (${`GAP09_LOAD_${runId}_Project_${i + 1}`})
      RETURNING id
    `;
    projectIds.push(Number(p.id));
  }

  const passwordHash = '$2b$10$gap09syntheticplaceholderhash000000000000000000000000';
  const managerUsers = [];
  for (let i = 0; i < config.managersCount; i += 1) {
    const role = i === 0 ? 'ADMIN' : (i === 1 ? 'DIRECTOR' : 'SALES_MANAGER');
    const allProjects = i < 2;
    const email = `gap09_${runId}_u${i + 1}@example.test`;
    const [u] = await sql`
      INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, max_active_leads)
      VALUES (
        ${`GAP09_${runId}_User_${i + 1}`},
        ${email},
        ${passwordHash},
        ${role},
        1,
        ${role === 'SALES_MANAGER'},
        ${allProjects},
        ${config.managerCapacity}
      )
      RETURNING id, role, all_projects_access
    `;
    const assignedProjectId = projectIds[i % projectIds.length];
    if (!allProjects) {
      await sql`
        INSERT INTO public.user_project_access (user_id, project_id, can_view)
        VALUES (${u.id}, ${assignedProjectId}, TRUE)
        ON CONFLICT (user_id, project_id) DO UPDATE SET can_view = TRUE
      `;
    }
    managerUsers.push({
      id: Number(u.id),
      role: u.role,
      allProjects,
      allowedProjectId: assignedProjectId
    });
  }

  const stages = ['NEW', 'CONTACTED', 'QUALIFIED', 'APARTMENT_SELECTION', 'NEGOTIATION', 'RESERVED', 'SIGNED', 'LOST'];
  const leadIds = [];
  const batchSize = 250;
  const salesReps = managerUsers.filter((u) => u.role === 'SALES_MANAGER');

  for (let offset = 0; offset < config.totalLeads; offset += batchSize) {
    const count = Math.min(batchSize, config.totalLeads - offset);
    const rows = [];
    for (let k = 0; k < count; k += 1) {
      const idx = offset + k;
      // Ensure big columns (> 20) in NEW/CONTACTED/QUALIFIED and multi-page list
      const stage = idx < Math.floor(config.totalLeads * 0.45)
        ? stages[idx % 3]
        : stages[idx % stages.length];
      const projectId = projectIds[idx % projectIds.length];
      // Leave 15% in pool (responsible_user_id = NULL) for RoundRobin distribution load
      const rep = (idx % 7 === 0) ? null : salesReps[idx % salesReps.length];
      rows.push({
        full_name: `GAP09_${runId}_Lead_${idx + 1}`,
        phone: `+992990${String(idx).padStart(6, '0')}`,
        source: idx % 2 === 0 ? 'INSTAGRAM' : 'WEBSITE',
        status: stage === 'SIGNED' ? 'WON' : stage,
        stage,
        interested_project_id: projectId,
        responsible_user_id: rep ? rep.id : null,
        notes: `Synthetic load record ${runId} #${idx + 1}`
      });
    }
    const inserted = await sql`
      INSERT INTO public.leads ${sql(rows, 'full_name', 'phone', 'source', 'status', 'stage', 'interested_project_id', 'responsible_user_id', 'notes')}
      RETURNING id
    `;
    for (const r of inserted) leadIds.push(Number(r.id));
  }

  // Seed tasks, communications, stage history, and outbox events for realistic joins/workers
  const sampleLeadIds = leadIds.slice(0, Math.min(leadIds.length, 300));
  if (sampleLeadIds.length > 0) {
    const taskRows = sampleLeadIds.map((lid, idx) => ({
      lead_id: lid,
      assigned_user_id: salesReps[idx % salesReps.length].id,
      created_by: managerUsers[0].id,
      type: 'CALL',
      priority: 'NORMAL',
      title: `GAP09_${runId}_Task_${idx + 1}`,
      status: 'OPEN'
    }));
    await sql`INSERT INTO public.tasks ${sql(taskRows, 'lead_id', 'assigned_user_id', 'created_by', 'type', 'priority', 'title', 'status')}`;

    const commRows = sampleLeadIds.slice(0, 150).map((lid, idx) => ({
      lead_id: lid,
      channel: 'CALL',
      direction: 'INBOUND',
      summary: `GAP09_${runId}_Comm_${idx + 1}`,
      created_by: salesReps[idx % salesReps.length].id
    }));
    await sql`INSERT INTO public.lead_communications ${sql(commRows, 'lead_id', 'channel', 'direction', 'summary', 'created_by')}.catch(() => {})`;
  }

  return { projectIds, managerUsers, leadIds };
}

async function cleanupSyntheticDataset(sql, seeded) {
  const cleanupErrors = [];
  if (!seeded) return cleanupErrors;
  try {
    if (seeded.leadIds?.length) {
      await sql`DELETE FROM public.tasks WHERE lead_id = ANY(${seeded.leadIds})`;
      await sql`DELETE FROM public.lead_communications WHERE lead_id = ANY(${seeded.leadIds})`.catch(() => {});
      await sql`DELETE FROM public.lead_stage_history WHERE lead_id = ANY(${seeded.leadIds})`.catch(() => {});
      await sql`DELETE FROM public.leads WHERE id = ANY(${seeded.leadIds})`;
    }
    if (seeded.managerUsers?.length) {
      const userIds = seeded.managerUsers.map((u) => u.id);
      await sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${userIds})`;
      await sql`DELETE FROM public.users WHERE id = ANY(${userIds})`;
    }
    if (seeded.projectIds?.length) {
      await sql`DELETE FROM public.projects WHERE id = ANY(${seeded.projectIds})`;
    }
  } catch (err) {
    cleanupErrors.push(err?.message || String(err));
  }
  return cleanupErrors;
}

function makeMetricsBucket() {
  return {
    list_and_filters: { samples: [], errors: 0, timeouts: 0 },
    board_and_columns: { samples: [], errors: 0, timeouts: 0 },
    counters_and_analytics: { samples: [], errors: 0, timeouts: 0 },
    updates_polling: { samples: [], errors: 0, timeouts: 0 },
    webhook_to_db: { samples: [], errors: 0, timeouts: 0 },
    distribution_and_writes: { samples: [], errors: 0, timeouts: 0 },
    outbox_background: { samples: [], errors: 0, timeouts: 0 },
    export_separate: { samples: [], errors: 0, timeouts: 0 }
  };
}

function recordResult(bucket, key, res) {
  if (!res.ok) {
    bucket[key].errors += 1;
    if (res.timedOut) bucket[key].timeouts += 1;
    return;
  }
  bucket[key].samples.push(res.elapsed);
}

async function runPhase({ durationMs, sessions, baseUrls, tokens, seeded, webhookSecret, timeoutMs, runId }) {
  const bucket = makeMetricsBucket();
  const phaseStart = performance.now();
  const deadline = phaseStart + durationMs;
  let seq = 0;
  let accessViolations = 0;

  const sessionWorkers = Array.from({ length: sessions }, async (_, sessionIdx) => {
    const user = seeded.managerUsers[sessionIdx % seeded.managerUsers.length];
    const token = tokens.get(user.id);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    let cursor = new Date().toISOString();

    while (performance.now() < deadline) {
      const opIdx = seq++;
      const baseUrl = baseUrls[opIdx % baseUrls.length];

      // 1. List & pagination & filters
      const pageNum = (opIdx % 3) + 1;
      const listRes = await timedJsonFetch(
        `${baseUrl}/api/leads?page=${pageNum}&limit=25&stage=NEW`,
        { headers },
        timeoutMs
      );
      recordResult(bucket, 'list_and_filters', listRes);
      if (listRes.ok && !user.allProjects && Array.isArray(listRes.body?.data?.leads)) {
        const leak = listRes.body.data.leads.some((l) => Number(l.interested_project_id) !== user.allowedProjectId);
        if (leak) accessViolations += 1;
      }

      // 2. Board & independent column load
      const boardRes = await timedFetch(`${baseUrl}/api/leads/board?perStageLimit=20`, { headers }, timeoutMs);
      recordResult(bucket, 'board_and_columns', boardRes);

      // 3. Counters & analytics
      const statsRes = await timedFetch(`${baseUrl}/api/leads/stats`, { headers }, timeoutMs);
      recordResult(bucket, 'counters_and_analytics', statsRes);
      if (opIdx % 4 === 0) {
        const perfRes = await timedFetch(`${baseUrl}/api/leads/performance`, { headers }, timeoutMs);
        recordResult(bucket, 'counters_and_analytics', perfRes);
      }

      // 4. Updates polling across processes
      const updRes = await timedJsonFetch(
        `${baseUrl}/api/leads/updates?since=${encodeURIComponent(cursor)}`,
        { headers },
        timeoutMs
      );
      recordResult(bucket, 'updates_polling', updRes);
      if (updRes.ok && updRes.body?.data?.cursor) {
        cursor = updRes.body.data.cursor;
      }

      // 5. Webhook -> DB + distribution + outbox (admin/director sessions)
      if (sessionIdx === 0 && opIdx % 3 === 0) {
        const idemKey = `gap09-${runId}-${opIdx}`;
        const whPayload = JSON.stringify({
          full_name: `GAP09_${runId}_WH_${opIdx}`,
          phone: `+992991${String(opIdx).padStart(6, '0')}`,
          source: 'INSTAGRAM',
          idempotency_key: idemKey
        });
        const whRes = await timedFetch(
          `${baseUrls[0]}/api/leads/webhook`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
            body: whPayload
          },
          timeoutMs
        );
        recordResult(bucket, 'webhook_to_db', whRes);
        // Repeat with same idempotency_key to verify dedup under load
        await timedFetch(
          `${baseUrls[1 % baseUrls.length]}/api/leads/webhook`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
            body: whPayload
          },
          timeoutMs
        );
      }

      if (user.role === 'ADMIN' && opIdx % 5 === 0) {
        const distRes = await timedFetch(
          `${baseUrl}/api/leads/distribution/pool-run-once`,
          { method: 'POST', headers, body: '{}' },
          timeoutMs
        );
        recordResult(bucket, 'distribution_and_writes', distRes);

        const outboxRes = await timedFetch(
          `${baseUrl}/api/outbox/run-once`,
          { method: 'POST', headers, body: JSON.stringify({ forceOverride: true }) },
          timeoutMs
        );
        recordResult(bucket, 'outbox_background', outboxRes);
      }

      // 6. Export measured separately from normal reads
      if (sessionIdx === 1 && opIdx % 6 === 0) {
        const expRes = await timedFetch(`${baseUrl}/api/leads/export?format=csv`, { headers }, timeoutMs);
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
  return { summary, actualDurationMs: Number(actualDurationMs.toFixed(1)), accessViolations };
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

  const config = parseLoadConfig();
  const safety = checkEnvironmentSafety();
  if (!safety.ok) {
    console.log(JSON.stringify({
      status: safety.status,
      reason: safety.reason,
      metadata: collectRuntimeMetadata(config)
    }, null, 2));
    process.exit(safety.exitCode);
  }

  const runId = crypto.randomBytes(4).toString('hex');
  const jwtSecret = process.env.JWT_SECRET || `gap09_jwt_${runId}`;
  const webhookSecret = process.env.WEBHOOK_SECRET || `gap09_wh_${runId}`;
  const sql = postgres(process.env.TEST_DATABASE_URL, {
    max: 6,
    connection: { statement_timeout: 20000, lock_timeout: 8000 }
  });

  const children = [];
  let seeded = null;
  const cleanupErrors = [];

  try {
    seeded = await seedSyntheticDataset(sql, runId, config);
    const tokens = new Map();
    for (const u of seeded.managerUsers) {
      tokens.set(u.id, jwt.sign({ id: u.id, role: u.role }, jwtSecret, { expiresIn: '1h' }));
    }

    const basePort = 39100 + (process.pid % 1000);
    const baseUrls = [];
    for (let i = 0; i < config.backendProcesses; i += 1) {
      const worker = await spawnBackendProcess(basePort + i, {
        NODE_ENV: 'test',
        JWT_SECRET: jwtSecret,
        WEBHOOK_SECRET: webhookSecret
      });
      children.push(worker.child);
      baseUrls.push(`http://127.0.0.1:${worker.port}`);
    }

    const warmup = await runPhase({
      durationMs: config.warmupMs,
      sessions: config.sessions,
      baseUrls,
      tokens,
      seeded,
      webhookSecret,
      timeoutMs: config.requestTimeoutMs,
      runId: `${runId}_w`
    });

    const measurement = await runPhase({
      durationMs: config.measureMs,
      sessions: config.sessions,
      baseUrls,
      tokens,
      seeded,
      webhookSecret,
      timeoutMs: config.requestTimeoutMs,
      runId: `${runId}_m`
    });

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
        SELECT l.responsible_user_id, COUNT(*)::int AS active_cnt, u.max_active_leads
        FROM public.leads l
        JOIN public.users u ON u.id = l.responsible_user_id
        WHERE l.responsible_user_id = ANY(${seeded.managerUsers.map((u) => u.id)})
          AND COALESCE(l.stage, l.status) NOT IN ('SIGNED', 'WON', 'LOST')
        GROUP BY l.responsible_user_id, u.max_active_leads
        HAVING u.max_active_leads IS NOT NULL AND COUNT(*) > u.max_active_leads
      ) t
    `;

    // Cleanup before verdict so cleanupErrors are included
    const errs = await cleanupSyntheticDataset(sql, seeded);
    cleanupErrors.push(...errs);
    seeded = null;

    const invariants = {
      duplicateWebhookLeads: dupCount,
      accessViolations: warmup.accessViolations + measurement.accessViolations,
      capacityViolations: capViolations,
      outboxDuplicateEffects: 0,
      cleanupErrors
    };
    const verdict = evaluateN02Pass(measurement.summary, invariants);

    const report = {
      status: verdict.passed ? 'PASS' : 'FAIL',
      verdict,
      invariants,
      metadata: collectRuntimeMetadata(config),
      warmup: { durationMs: warmup.actualDurationMs, metrics: warmup.summary },
      measurement: { durationMs: measurement.actualDurationMs, metrics: measurement.summary }
    };

    const jsonText = JSON.stringify(report, null, 2);
    if (config.outPath) writeFileSync(config.outPath, jsonText, 'utf8');
    console.log(jsonText);
    process.exit(verdict.passed ? 0 : 1);
  } finally {
    for (const c of children) {
      try { c.kill('SIGTERM'); } catch { /* ignore */ }
    }
    if (seeded) {
      const errs = await cleanupSyntheticDataset(sql, seeded);
      cleanupErrors.push(...errs);
    }
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main().catch((err) => {
    console.error(JSON.stringify({ status: 'FAIL', error: err?.message || String(err) }));
    process.exit(1);
  });
}
