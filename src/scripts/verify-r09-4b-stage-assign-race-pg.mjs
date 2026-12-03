/**
 * R09.4B: 2-Process PostgreSQL Race Verification for Stage Transition & Manager Assignment.
 *
 * Scenarios (independent processes + IPC barrier + bounded timeouts):
 *   1. `stage_vs_stage_same_version`: two processes call `fn_update_lead_stage_atomic`
 *      with identical `p_expected_version = 1` -> exactly 1 winner (`version = 2`),
 *      1 `VERSION_CONFLICT`, 1 `lead_stage_history` row, 1 `LEAD_STAGE_CHANGED` outbox row.
 *   2. `stage_vs_assign_same_version`: Process 1 calls `fn_update_lead_stage_atomic` (`expected_version = 1`)
 *      while Process 2 calls `fn_assign_lead_atomic` (`expected_version = 1`) ->
 *      exactly 1 winner (`version = 2`), 1 `VERSION_CONFLICT`, 0 duplicate history/outbox rows.
 *
 * Exits with code 2 (NOT_RUN) when TEST_DATABASE_URL is missing.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  console.log(JSON.stringify({ status: 'NOT_RUN', reason: 'TEST_DATABASE_URL is not set' }));
  process.exit(2);
}

const CHILD_TIMEOUT_MS = 12000;
const sql = postgres(dbUrl, {
  max: 4,
  connection: { statement_timeout: 12000, lock_timeout: 8000 }
});

const activeChildren = new Set();

function killAllActiveChildren() {
  for (const child of activeChildren) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  activeChildren.clear();
}

function spawnSyncedChild(mode, payload) {
  const selfPath = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [selfPath, '--child', mode, JSON.stringify(payload)], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  activeChildren.add(child);

  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { err += d.toString(); });

  const timeoutHandle = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }, CHILD_TIMEOUT_MS);

  const readyPromise = new Promise((resolve, reject) => {
    child.once('message', (msg) => {
      if (msg?.ready) resolve();
      else reject(new Error(`Unexpected handshake: ${JSON.stringify(msg)}`));
    });
    child.once('error', reject);
  });

  const donePromise = new Promise((resolve, reject) => {
    child.on('close', (code, signal) => {
      clearTimeout(timeoutHandle);
      activeChildren.delete(child);
      if (code !== 0) return reject(new Error(`Child ${mode} exited code=${code} signal=${signal}: ${err || out}`));
      try {
        resolve(JSON.parse(out.trim().split('\n').pop()));
      } catch (e) {
        reject(new Error(`Invalid child output: ${out} (${e.message})`));
      }
    });
  });

  return { child, readyPromise, donePromise, go: () => child.send({ go: true }) };
}

if (process.argv.includes('--child')) {
  const idx = process.argv.indexOf('--child');
  const mode = process.argv[idx + 1];
  const payload = JSON.parse(process.argv[idx + 2]);

  await sql`SELECT 1`;
  process.send({ ready: true });
  await new Promise((resolve) => process.once('message', (m) => { if (m?.go) resolve(); }));

  let res;
  if (mode === 'stage') {
    res = (await sql`
      SELECT public.fn_update_lead_stage_atomic(
        ${payload.leadId}, ${payload.targetStage}, NULL, NULL, ${payload.actorId},
        ${payload.expectedVersion}, ${payload.idempotencyKey}, NULL, NULL, NULL, NULL
      ) AS r
    `)[0].r;
  } else if (mode === 'assign') {
    res = (await sql`
      SELECT public.fn_assign_lead_atomic(
        ${payload.leadId}, ${payload.repId}, ${payload.actorId}, 'MANUAL', 25, true, ${payload.expectedVersion}
      ) AS r
    `)[0].r;
  } else {
    throw new Error(`Unknown child mode: ${mode}`);
  }

  console.log(JSON.stringify(res));
  await sql.end({ timeout: 3 });
  process.exit(0);
}

const runTag = `r094b_${crypto.randomBytes(4).toString('hex')}`;
const created = { projectId: null, userIds: [], leadIds: [] };
const cleanupErrors = [];

try {
  const [proj] = await sql`INSERT INTO public.projects (name) VALUES (${runTag + '_proj'}) RETURNING id`;
  created.projectId = Number(proj.id);

  const [admin] = await sql`
    INSERT INTO public.users (name, email, role, is_active, all_projects_access)
    VALUES (${runTag + '_adm'}, ${runTag + '_adm@test.local'}, 'ADMIN', 1, true)
    RETURNING id
  `;
  const [rep] = await sql`
    INSERT INTO public.users (name, email, role, is_active, is_sales_rep, all_projects_access)
    VALUES (${runTag + '_rep'}, ${runTag + '_rep@test.local'}, 'SALES_MANAGER', 1, true, true)
    RETURNING id
  `;
  created.userIds.push(Number(admin.id), Number(rep.id));

  // Scenario 1: stage vs stage at same expected_version = 1
  const [l1] = await sql`
    INSERT INTO public.leads (full_name, status, stage, version, interested_project_id, responsible_user_id)
    VALUES (${runTag + '_l1'}, 'NEW', 'NEW', 1, ${created.projectId}, ${rep.id})
    RETURNING id
  `;
  created.leadIds.push(Number(l1.id));

  const s1a = spawnSyncedChild('stage', {
    leadId: Number(l1.id), targetStage: 'IN_PROGRESS', actorId: Number(admin.id),
    expectedVersion: 1, idempotencyKey: `${runTag}_s1a`
  });
  const s1b = spawnSyncedChild('stage', {
    leadId: Number(l1.id), targetStage: 'NEGOTIATION', actorId: Number(admin.id),
    expectedVersion: 1, idempotencyKey: `${runTag}_s1b`
  });
  await Promise.all([s1a.readyPromise, s1b.readyPromise]);
  s1a.go();
  s1b.go();
  const [r1a, r1b] = await Promise.all([s1a.donePromise, s1b.donePromise]);

  const s1Winners = [r1a, r1b].filter((r) => r.success === true);
  const s1Conflicts = [r1a, r1b].filter((r) => r.success === false && r.error_code === 'VERSION_CONFLICT');
  assert.equal(s1Winners.length, 1, `Scenario 1 expected 1 winner, got ${JSON.stringify([r1a, r1b])}`);
  assert.equal(s1Conflicts.length, 1, `Scenario 1 expected 1 VERSION_CONFLICT, got ${JSON.stringify([r1a, r1b])}`);

  const [{ c: hist1 }] = await sql`SELECT COUNT(*)::int AS c FROM public.lead_stage_history WHERE lead_id = ${l1.id}`;
  const [{ c: outbox1 }] = await sql`SELECT COUNT(*)::int AS c FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ${String(l1.id)} AND event_type = 'LEAD_STAGE_CHANGED'`;
  assert.equal(hist1, 1, 'Scenario 1 must produce exactly 1 stage history row');
  assert.equal(outbox1, 1, 'Scenario 1 must produce exactly 1 LEAD_STAGE_CHANGED outbox row');

  // Scenario 2: stage transition vs manager assignment at same expected_version = 1
  const [l2] = await sql`
    INSERT INTO public.leads (full_name, status, stage, version, interested_project_id, responsible_user_id)
    VALUES (${runTag + '_l2'}, 'NEW', 'NEW', 1, ${created.projectId}, NULL)
    RETURNING id
  `;
  created.leadIds.push(Number(l2.id));

  const s2Stage = spawnSyncedChild('stage', {
    leadId: Number(l2.id), targetStage: 'IN_PROGRESS', actorId: Number(admin.id),
    expectedVersion: 1, idempotencyKey: `${runTag}_s2stage`
  });
  const s2Assign = spawnSyncedChild('assign', {
    leadId: Number(l2.id), repId: Number(rep.id), actorId: Number(admin.id), expectedVersion: 1
  });
  await Promise.all([s2Stage.readyPromise, s2Assign.readyPromise]);
  s2Stage.go();
  s2Assign.go();
  const [r2Stage, r2Assign] = await Promise.all([s2Stage.donePromise, s2Assign.donePromise]);

  const s2Winners = [r2Stage, r2Assign].filter((r) => r.success === true);
  const s2Conflicts = [r2Stage, r2Assign].filter((r) => r.success === false && r.error_code === 'VERSION_CONFLICT');
  assert.equal(s2Winners.length, 1, `Scenario 2 expected 1 winner, got ${JSON.stringify([r2Stage, r2Assign])}`);
  assert.equal(s2Conflicts.length, 1, `Scenario 2 expected 1 VERSION_CONFLICT, got ${JSON.stringify([r2Stage, r2Assign])}`);

  const [{ c: hist2 }] = await sql`SELECT COUNT(*)::int AS c FROM public.lead_stage_history WHERE lead_id = ${l2.id}`;
  const [{ c: assign2 }] = await sql`SELECT COUNT(*)::int AS c FROM public.lead_assignment_history WHERE lead_id = ${l2.id}`;
  assert.equal(hist2 + assign2, 1, 'Scenario 2 must record exactly 1 winning mutation in history');

  console.log(JSON.stringify({
    status: 'PASS',
    scenarios: {
      stage_vs_stage_same_version: 'PASS',
      stage_vs_assign_same_version: 'PASS'
    }
  }));
} finally {
  killAllActiveChildren();
  const runClean = async (label, fn) => {
    try { await fn(); } catch (e) { cleanupErrors.push(`${label}: ${e.message}`); }
  };
  if (created.leadIds.length) {
    await runClean('delete_outbox', () => sql`DELETE FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${created.leadIds.map(String)})`);
    await runClean('delete_stage_hist', () => sql`DELETE FROM public.lead_stage_history WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('delete_assign_hist', () => sql`DELETE FROM public.lead_assignment_history WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('delete_leads', () => sql`DELETE FROM public.leads WHERE id = ANY(${created.leadIds})`);
  }
  if (created.userIds.length) {
    await runClean('delete_users', () => sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`);
  }
  if (created.projectId) {
    await runClean('delete_project', () => sql`DELETE FROM public.projects WHERE id = ${created.projectId}`);
  }
  await sql.end({ timeout: 5 }).catch((e) => cleanupErrors.push(`sql_end: ${e.message}`));
  if (cleanupErrors.length > 0) {
    console.error(JSON.stringify({ status: 'FAIL', reason: 'CLEANUP_ERRORS', cleanupErrors }));
    process.exitCode = 1;
  }
}
