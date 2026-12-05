/**
 * R09.4D Browser UI Latency & Cross-Process Verification under 2-Process + 10-Session Load.
 *
 * Measures real Chromium DOM appearance latency on /leads (served by Process B via Vite)
 * after writing a unique lead via Process A, while 10 concurrent API load sessions run
 * against both backend processes.
 *
 * Also verifies:
 *   - /leads Kanban board view renders under load
 *   - /leads List view renders under load
 *   - Opening a lead card renders card details and first page of history/timeline
 *   - Zero console errors, zero page errors, zero 5xx API responses during browser run
 */
import 'dotenv/config';
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import {
  N02_CRITERIA,
  checkEnvironmentSafety,
  cleanupSyntheticDataset,
  parseLoadConfig,
  seedSyntheticDataset,
  summarizeLatencies
} from './load-test-gap09-n02.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '../..');

function parseCliArgs(argv = process.argv.slice(2)) {
  const getArg = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : fallback;
  };
  return {
    clientDir: path.resolve(getArg('--client-dir', path.resolve(serverDir, '../client'))),
    observations: Math.max(10, Number(getArg('--observations', 12))),
    sessions: Math.max(10, Number(getArg('--sessions', 10))),
    totalLeads: Math.max(100, Number(getArg('--total-leads', 1000))),
    portA: Number(getArg('--port-a', 3971)),
    portB: Number(getArg('--port-b', 3972)),
    vitePort: Number(getArg('--vite-port', 4174)),
    outPath: getArg('--out', '')
  };
}

function killProcessTree(proc) {
  if (!proc || proc.killed || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

async function waitForHttpReady(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

function spawnBackendProcess(port, envOverrides) {
  const workerScript = path.join(__dirname, 'load-test-gap09-n02.mjs');
  const child = spawn(process.execPath, [workerScript, '--backend-worker', String(port)], {
    cwd: serverDir,
    env: {
      ...process.env,
      ...envOverrides,
      NODE_ENV: 'test',
      PORT: String(port)
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  let logs = '';
  child.stdout?.resume();
  child.stderr?.on('data', (d) => { logs = (logs + d.toString()).slice(-4000); });
  return { child, getLogs: () => logs };
}

function spawnViteDevServer(clientDir, vitePort, apiBaseUrl) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const child = spawn(
    npmCmd,
    ['--prefix', clientDir, 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(vitePort)],
    {
      shell: true,
      env: {
        ...process.env,
        VITE_API_URL: apiBaseUrl
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  let logs = '';
  child.stdout?.resume();
  child.stderr?.on('data', (d) => { logs = (logs + d.toString()).slice(-4000); });
  return { child, getLogs: () => logs };
}

async function main() {
  const cli = parseCliArgs();
  const safety = checkEnvironmentSafety(process.env);
  if (!safety.ok) {
    console.error(JSON.stringify({ status: 'FAIL', error: safety.reason }));
    process.exit(1);
  }

  let playwright;
  try {
    playwright = await import('playwright');
  } catch (err) {
    console.error(JSON.stringify({ status: 'NOT_RUN', error: `Playwright unavailable: ${err.message}` }));
    process.exit(2);
  }

  const runId = `${Date.now().toString(36)}b`;
  const config = parseLoadConfig(process.env, ['--total-leads', String(cli.totalLeads), '--sessions', String(cli.sessions)]);
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (!testDbUrl) {
    throw new Error('TEST_DATABASE_URL is required for test writes (never fall back to DATABASE_URL)');
  }
  const sql = postgres(testDbUrl, { max: 8 });
  const tracker = {
    projectIds: [],
    buildingIds: [],
    unitIds: [],
    managerUsers: [],
    leadIds: [],
    dealIds: [],
    taskIds: [],
    commIds: [],
    stageHistoryIds: []
  };
  const procs = [];
  let browser = null;
  let stopLoad = false;

  try {
    await seedSyntheticDataset(sql, runId, config, tracker);
    const adminUser = tracker.managerUsers.find((u) => u.role === 'ADMIN');
    if (!adminUser) throw new Error('Seeded ADMIN user missing');

    const jwtSecret = process.env.JWT_SECRET || 'gap09-synthetic-jwt-secret-key';
    const webhookSecret = process.env.WEBHOOK_SECRET || 'gap09-synthetic-webhook-secret';
    const adminToken = jwt.sign(
      { id: adminUser.id, userId: adminUser.id, role: adminUser.role, name: `GAP09_${runId}_User_1`, email: `gap09_${runId}_u1@example.test` },
      jwtSecret,
      { expiresIn: '2h' }
    );

    const procA = spawnBackendProcess(cli.portA, { JWT_SECRET: jwtSecret, WEBHOOK_SECRET: webhookSecret });
    const procB = spawnBackendProcess(cli.portB, { JWT_SECRET: jwtSecret, WEBHOOK_SECRET: webhookSecret });
    procs.push(procA.child, procB.child);

    await Promise.all([
      waitForHttpReady(`http://127.0.0.1:${cli.portA}/api/health`),
      waitForHttpReady(`http://127.0.0.1:${cli.portB}/api/health`)
    ]);

    const vite = spawnViteDevServer(cli.clientDir, cli.vitePort, `http://127.0.0.1:${cli.portB}/api`);
    procs.push(vite.child);
    const clientOrigin = `http://127.0.0.1:${cli.vitePort}`;
    await waitForHttpReady(clientOrigin, 45000);

    // Start 10 concurrent background API load sessions across Process A and Process B
    const tokensByUser = tracker.managerUsers.map((u, idx) => jwt.sign(
      { id: u.id, userId: u.id, role: u.role, name: `GAP09_${runId}_User_${idx + 1}`, email: `gap09_${runId}_u${idx + 1}@example.test` },
      jwtSecret,
      { expiresIn: '2h' }
    ));

    let bgRequests = 0;
    let bgErrors = 0;
    const baseUrls = [`http://127.0.0.1:${cli.portA}`, `http://127.0.0.1:${cli.portB}`];
    const sampleLeadId = tracker.leadIds[0];

    const bgLoops = Array.from({ length: cli.sessions }, (_, sIdx) => (async () => {
      const token = tokensByUser[sIdx % tokensByUser.length];
      let step = 0;
      while (!stopLoad) {
        const base = baseUrls[(sIdx + step) % 2];
        const pathChoice = step % 4 === 0
          ? '/api/leads?limit=50'
          : step % 4 === 1
            ? '/api/leads/board?perStageLimit=20'
            : step % 4 === 2
              ? '/api/leads/stats'
              : (sIdx < 2 ? `/api/leads/${sampleLeadId}` : '/api/leads?limit=25');
        try {
          const res = await fetch(`${base}${pathChoice}`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          bgRequests += 1;
          if (!res.ok) bgErrors += 1;
        } catch {
          bgRequests += 1;
          bgErrors += 1;
        }
        step += 1;
        await new Promise((r) => setTimeout(r, 40));
      }
    })());

    // Launch real headless Chromium and open /leads served via Vite -> Process B
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([
      {
        name: 'jwt',
        value: adminToken,
        domain: '127.0.0.1',
        path: '/',
        httpOnly: true,
        sameSite: 'Lax'
      }
    ]);

    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const api5xx = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err?.message || String(err));
    });
    page.on('response', (res) => {
      if (res.url().includes('/api/') && res.status() >= 500) {
        api5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    try {
      await page.goto(`${clientOrigin}/leads`, { waitUntil: 'networkidle', timeout: 45000 });
      await page.waitForSelector('text=Лиды', { timeout: 20000 }).catch(() => {});

      // Verify Board (Kanban) view renders seeded leads
      await page.waitForFunction(
        (prefix) => document.body && document.body.innerText.includes(prefix),
        `GAP09_${runId}_Lead_`,
        { timeout: 20000 }
      );
    } catch (navErr) {
      const url = page.url();
      const bodySnippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 500)).catch(() => '');
      throw new Error(`${navErr.message} | url=${url} | consoleErrors=${JSON.stringify(consoleErrors)} | api5xx=${JSON.stringify(api5xx)} | body=${JSON.stringify(bodySnippet)}`);
    }
    const boardViewVerified = true;

    // Verify List view renders seeded leads under load
    let listViewVerified = false;
    const listBtn = page.getByRole('button', { name: /Список/i });
    if (await listBtn.count() > 0) {
      await listBtn.first().click();
      await page.waitForFunction(
        (prefix) => document.body && document.body.innerText.includes(prefix),
        `GAP09_${runId}_Lead_`,
        { timeout: 20000 }
      );
      listViewVerified = true;
      const kanbanBtn = page.getByRole('button', { name: /Канбан|Воронка/i });
      if (await kanbanBtn.count() > 0) {
        await kanbanBtn.first().click();
        await page.waitForTimeout(300);
      }
    }

    // Measure N >= 10 real UI DOM propagation latencies: write to Process A -> appear in active /leads DOM on Process B
    const uiLatenciesMs = [];
    const createdLeads = [];
    for (let i = 0; i < cli.observations; i += 1) {
      const uniqueName = `GAP09_${runId}_UIOBS_${i + 1}_${Date.now().toString(36)}`;
      const tWrite = performance.now();
      const createRes = await fetch(`http://127.0.0.1:${cli.portA}/api/leads`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          full_name: uniqueName,
          phone: `+992999${String(i + 100).padStart(6, '0')}`,
          source: 'WEBSITE',
          stage: 'NEW',
          interested_project_id: tracker.projectIds[0]
        })
      });
      const createJson = await createRes.json().catch(() => null);
      if (!createRes.ok || createJson?.status !== 'success') {
        throw new Error(`POST /api/leads on Process A failed: HTTP ${createRes.status} ${JSON.stringify(createJson)}`);
      }
      const createdId = Number(createJson?.data?.lead?.id || createJson?.data?.id || 0);
      if (createdId > 0) {
        tracker.leadIds.push(createdId);
        createdLeads.push({ id: createdId, uniqueName });
      }

      await page.waitForFunction(
        (needle) => document.body && document.body.innerText.includes(needle),
        uniqueName,
        { timeout: 20000, polling: 100 }
      );
      const appearMs = performance.now() - tWrite;
      uiLatenciesMs.push(Number(appearMs.toFixed(2)));

      await page.waitForTimeout(600);
    }

    // Series of N >= 10 real history first-page measurements + real content verification
    let cardOpenVerified = false;
    const historyLatenciesMs = [];
    const verifiedMarkers = [];
    for (let i = 0; i < createdLeads.length; i += 1) {
      const { id: targetId, uniqueName } = createdLeads[i];
      const historyMarker = `R094E_HISTORY_${runId}_${i + 1}`;
      await sql`
        INSERT INTO public.lead_status_history (lead_id, from_status, to_status, changed_by_user_id, comment)
        VALUES (${targetId}, 'NEW', 'IN_PROGRESS', ${adminUser.id}, ${historyMarker})
      `;
      await sql`
        INSERT INTO public.lead_stage_history (lead_id, from_stage, to_stage, actor_user_id, reason)
        VALUES (${targetId}, 'NEW', 'IN_PROGRESS', ${adminUser.id}, ${historyMarker})
      `;

      const cardTarget = page.getByText(uniqueName).first();
      await cardTarget.click();
      const historyTabBtn = page.getByRole('button', { name: /История/i }).first();
      await historyTabBtn.waitFor({ state: 'visible', timeout: 15000 });
      cardOpenVerified = true;

      const tHist = performance.now();
      await historyTabBtn.click();
      try {
        await page.waitForFunction(
          (marker) => (
            document.body
            && document.body.innerText.toLowerCase().includes('история назначения и движения лида')
            && document.body.innerText.includes(marker)
          ),
          historyMarker,
          { timeout: 15000 }
        );
      } catch (histErr) {
        const snippet = await page.evaluate(() => (document.body?.innerText || '').slice(-1000)).catch(() => '');
        throw new Error(`history_wait_fail[i=${i}, id=${targetId}, marker=${historyMarker}]: ${histErr.message} | tail=${JSON.stringify(snippet)}`);
      }
      historyLatenciesMs.push(Number((performance.now() - tHist).toFixed(2)));
      verifiedMarkers.push(historyMarker);

      await page.keyboard.press('Escape');
      const closedByEsc = await page.waitForFunction(
        () => !document.body || !document.body.innerText.toLowerCase().includes('история назначения и движения лида'),
        null,
        { timeout: 2000 }
      ).then(() => true).catch(() => false);
      if (!closedByEsc) {
        await page.locator('div.fixed.inset-0 button:has(svg)').last().click().catch(() => {});
        await page.waitForFunction(
          () => !document.body || !document.body.innerText.toLowerCase().includes('история назначения и движения лида'),
          null,
          { timeout: 10000 }
        );
      }
    }
    const historyFirstPageVerified = historyLatenciesMs.length >= cli.observations;

    stopLoad = true;
    await Promise.allSettled(bgLoops);

    const gitHead = (repoDir) => {
      try {
        const res = spawnSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
        return res.status === 0 ? res.stdout.trim() : null;
      } catch {
        return null;
      }
    };

    const uiSummary = summarizeLatencies(uiLatenciesMs, 0, 0, Math.max(1, uiLatenciesMs.reduce((a, b) => a + b, 0)));
    const historySummary = summarizeLatencies(historyLatenciesMs, 0, 0, Math.max(1, historyLatenciesMs.reduce((a, b) => a + b, 0)));
    const result = {
      status: (
        uiSummary.p95_ms <= N02_CRITERIA.pollingEventP95MsMax
        && boardViewVerified
        && listViewVerified
        && cardOpenVerified
        && historyFirstPageVerified
        && historySummary.p95_ms <= N02_CRITERIA.readApiP95MsMax
        && bgErrors === 0
        && consoleErrors.length === 0
        && pageErrors.length === 0
        && api5xx.length === 0
      ) ? 'PASS' : 'FAIL',
      metadata: {
        timestamp: new Date().toISOString(),
        backendSha: gitHead(serverDir),
        frontendSha: gitHead(cli.clientDir),
        nodeVersion: process.version,
        platform: `${process.platform}/${process.arch}`
      },
      runId,
      observations: cli.observations,
      samplesMs: uiLatenciesMs,
      uiAppearLatency: uiSummary,
      historyLoad: {
        verified: historyFirstPageVerified,
        observations: historyLatenciesMs.length,
        samplesMs: historyLatenciesMs,
        latency: historySummary,
        withinReadSla: historySummary.p95_ms <= N02_CRITERIA.readApiP95MsMax,
        canonicalStageUsed: 'IN_PROGRESS',
        sampleMarkersVerifiedCount: verifiedMarkers.length
      },
      thresholds: {
        pushMaxMs: N02_CRITERIA.pushEventP95MsMax,
        fallbackPollingMaxMs: N02_CRITERIA.pollingEventP95MsMax,
        readApiP95MsMax: N02_CRITERIA.readApiP95MsMax
      },
      meetsPushSla: uiSummary.p95_ms <= N02_CRITERIA.pushEventP95MsMax,
      meetsFallbackPollingSla: uiSummary.p95_ms <= N02_CRITERIA.pollingEventP95MsMax,
      views: {
        boardViewVerified,
        listViewVerified,
        cardOpenVerified,
        historyFirstPageVerified
      },
      backgroundLoad: {
        sessions: cli.sessions,
        totalRequests: bgRequests,
        errors: bgErrors
      },
      browserHealth: {
        consoleErrors,
        pageErrors,
        api5xx
      }
    };

    if (cli.outPath) {
      writeFileSync(cli.outPath, JSON.stringify(result, null, 2), 'utf8');
    }
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'PASS') process.exitCode = 1;
  } finally {
    stopLoad = true;
    if (browser) await browser.close().catch(() => {});
    for (const p of procs) killProcessTree(p);
    await cleanupSyntheticDataset(sql, runId, tracker).catch(() => {});
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ status: 'FAIL', error: err?.message || String(err) }));
  process.exit(1);
});
