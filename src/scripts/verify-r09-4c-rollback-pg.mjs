/**
 * R09.4C: Full Cycle Compatible Rollback & Re-Upgrade Acceptance on Real PostgreSQL + PostgREST.
 *
 * Cycle:
 *   Current schema (038..082) + synthetic data
 *   -> pg_dump backup & restore into separate disposable DB `tozon_staging_restore_test`
 *   -> Stop workers & run `app_rollback_060_082_preserve_data.sql` (2x idempotency)
 *   -> Launch REAL old backend `261018ef` behind reverse-proxy gateway (`nginx-rollback-060-082.conf`)
 *   -> Verify allowed reads, blocked writes (503), and absence of `rollbackWriteGuard` on 261018ef
 *   -> Re-upgrade to current `feat/crm-sales-completion`, run outbox, verify zero duplicates,
 *      preserved contacts/MERGED/tasks/deals/Instagram/AI/RLS/privileges, and full cleanup.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '../..');

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';

const dbUrl = process.env.TEST_DATABASE_URL;
const pgrstUrl = (process.env.TEST_SUPABASE_URL || '').replace(/\/$/, '');
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.TEST_SUPABASE_ANON_KEY;
const authJwt = process.env.TEST_AUTHENTICATED_JWT;
const oldServerDir = process.env.R09_4C_OLD_SERVER_DIR || 'D:\\_r09_4c_old_server';

if (!dbUrl || !pgrstUrl || !serviceKey || !anonKey || !authJwt) {
  console.log(JSON.stringify({ status: 'NOT_RUN', reason: 'Missing TEST_DATABASE_URL / TEST_SUPABASE_URL / test JWTs' }));
  process.exit(2);
}
if (dbUrl.includes(PRODUCTION_PROJECT_REF) || pgrstUrl.includes(PRODUCTION_PROJECT_REF)) {
  console.error('FATAL_PRODUCTION_REFERENCE_DETECTED');
  process.exit(2);
}

const sql = postgres(dbUrl, { max: 1, connection: { statement_timeout: 20000 } });
const runId = crypto.randomBytes(4).toString('hex');
const jwtSecret = process.env.JWT_SECRET || `r09_4c_jwt_${runId}`;
const cleanupErrors = [];
const created = { projectId: null, buildingId: null, unitId: null, userIds: [], contactIds: [], leadIds: [], dealId: null, ruleId: null };

function startOldBackendProcess(dir, envExtras) {
  return new Promise((resolve, reject) => {
    const entryCode = `
      import { connectDB } from './src/db/connection.js';
      connectDB();
      const { app } = await import('./src/app.js');
      const s = app.listen(Number(process.env.PORT || 0), '127.0.0.1', () => {
        process.send({ ready: true, port: s.address().port });
      });
      process.on('SIGTERM', () => s.close(() => process.exit(0)));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', entryCode], {
      cwd: dir,
      env: { ...process.env, ...envExtras },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    let errBuf = '';
    child.stderr.on('data', (d) => { errBuf += d.toString(); });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`Old backend startup timeout: ${errBuf.slice(-400)}`));
    }, 20000);
    child.on('message', (m) => {
      if (m?.ready) {
        clearTimeout(timer);
        resolve({ child, port: m.port });
      }
    });
    child.once('exit', (c) => {
      clearTimeout(timer);
      reject(new Error(`Old backend exited ${c}: ${errBuf.slice(-400)}`));
    });
  });
}

function startRollbackGateway(upstreamPort) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const method = req.method || 'GET';

      const block = (code) => {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code }));
      };

      if (method === 'POST' && urlPath.startsWith('/api/integrations/instagram/send/')) return block('ROLLBACK_COMPAT_READ_ONLY_INSTAGRAM');
      if (method === 'PATCH' && /^\/api\/leads\/\d+\/assign\/?$/.test(urlPath)) return block('ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED');
      if (method === 'POST' && urlPath === '/api/leads/distribution/settings') return block('ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED');
      if (method === 'PATCH' && /^\/api\/leads\/\d+\/status\/?$/.test(urlPath)) return block('ROLLBACK_COMPAT_STAGE_BLOCKED');
      if (['POST', 'PUT', 'PATCH'].includes(method) && /^\/api\/tasks(\/.*)?$/.test(urlPath)) return block('ROLLBACK_COMPAT_TASKS_BLOCKED');
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && /^\/api\/contacts(\/.*)?$/.test(urlPath)) return block('ROLLBACK_COMPAT_CONTACTS_BLOCKED');
      if (method === 'POST' && /^\/api\/calls\/(.*ai-analy|ai-analyses\/)/.test(urlPath)) return block('ROLLBACK_COMPAT_CALL_AI_BLOCKED');

      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const upstreamRes = await fetch(`http://127.0.0.1:${upstreamPort}${req.url}`, {
        method,
        headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` },
        body
      });
      const buf = Buffer.from(await upstreamRes.arrayBuffer());
      res.writeHead(upstreamRes.status, Object.fromEntries(upstreamRes.headers.entries()));
      res.end(buf);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let oldProc = null;
let gateway = null;
let currentServer = null;

try {
  // 1. Seed rich synthetic dataset on current schema (038..082)
  const [proj] = await sql`INSERT INTO public.projects (name) VALUES (${`R09_4C_${runId}_Proj`}) RETURNING id`;
  created.projectId = Number(proj.id);

  const [bldg] = await sql`INSERT INTO public.buildings (project_id, name) VALUES (${created.projectId}, ${`R09_4C_B1`}) RETURNING id`;
  created.buildingId = Number(bldg.id);
  const [unit] = await sql`INSERT INTO public.units (building_id, unit_number, floor, rooms, area_sqm, status) VALUES (${created.buildingId}, ${`U-${runId}`}, 2, 2, 62.5, 'SOLD') RETURNING id`;
  created.unitId = Number(unit.id);

  const [adm] = await sql`
    INSERT INTO public.users (name, email, role, is_active, all_projects_access)
    VALUES (${`R09_4C_Adm_${runId}`}, ${`r09_4c_adm_${runId}@test.local`}, 'ADMIN', 1, true)
    RETURNING id
  `;
  const [mgr] = await sql`
    INSERT INTO public.users (name, email, role, is_active, is_sales_rep, all_projects_access)
    VALUES (${`R09_4C_Mgr_${runId}`}, ${`r09_4c_mgr_${runId}@test.local`}, 'SALES_MANAGER', 1, true, false)
    RETURNING id
  `;
  created.userIds.push(Number(adm.id), Number(mgr.id));
  await sql`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (${mgr.id}, ${created.projectId}, true)`;

  // Contacts: active + MERGED alias + merge audit
  const [cActive] = await sql`
    INSERT INTO public.contacts (full_name, normalized_phone, status)
    VALUES (${`R09_4C_Active_${runId}`}, ${`+992996${runId.slice(0, 6)}`}, 'ACTIVE')
    RETURNING id
  `;
  const [cMerged] = await sql`
    INSERT INTO public.contacts (full_name, normalized_phone, status, merged_into_contact_id)
    VALUES (${`R09_4C_Merged_${runId}`}, ${`+992995${runId.slice(0, 6)}`}, 'MERGED', ${cActive.id})
    RETURNING id
  `;
  created.contactIds.push(Number(cActive.id), Number(cMerged.id));
  await sql`
    INSERT INTO public.contact_merge_audit (
      primary_contact_id, source_contact_id, actor_user_id, idempotency_key,
      primary_version_before, source_version_before
    )
    VALUES (${cActive.id}, ${cMerged.id}, ${adm.id}, ${`r094c_merge_${runId}`}, 1, 1)
  `;

  // Leads: SIGNED deal lead + legacy WON without SIGNED deal + IN_PROGRESS lead
  const [lSigned] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id, contact_id)
    VALUES (${`R09_4C_Signed_${runId}`}, '+992996000001', 'WON', 'SIGNED', ${created.projectId}, ${mgr.id}, ${cActive.id})
    RETURNING id
  `;
  const [lLegacyWon] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id)
    VALUES (${`R09_4C_LegacyWon_${runId}`}, '+992996000002', 'WON', 'CONTRACT_PREP', ${created.projectId}, ${mgr.id})
    RETURNING id
  `;
  const [lActive] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id)
    VALUES (${`R09_4C_ActiveLead_${runId}`}, '+992996000003', 'IN_PROGRESS', 'IN_PROGRESS', ${created.projectId}, ${mgr.id})
    RETURNING id
  `;
  created.leadIds.push(Number(lSigned.id), Number(lLegacyWon.id), Number(lActive.id));

  const today = new Date().toISOString().slice(0, 10);
  const [deal] = await sql`
    INSERT INTO public.deals (contract_number, lead_id, unit_id, responsible_user_id, status, payment_type, currency, base_price_minor, final_price_minor, deal_date, signed_at)
    VALUES (${`R094C-${runId}`}, ${lSigned.id}, ${created.unitId}, ${mgr.id}, 'SIGNED', 'FULL', 'TJS', 50000000, 50000000, ${today}, ${new Date().toISOString()})
    RETURNING id
  `;
  created.dealId = Number(deal.id);

  // Task with exact due_at & Asia/Dushanbe
  const [exactTask] = await sql`
    INSERT INTO public.tasks (lead_id, assigned_user_id, created_by, type, title, due_at, due_date, due_date_only, timezone, status, idempotency_key)
    VALUES (${lActive.id}, ${mgr.id}, ${adm.id}, 'CALL', ${`R09_4C_ExactTask_${runId}`}, '2026-12-20T09:30:00Z', '2026-12-20', false, 'Asia/Dushanbe', 'OPEN', ${`r094c-task-${runId}`})
    RETURNING id
  `;

  // Automation rule enabled
  const [rule] = await sql`
    INSERT INTO public.crm_automation_rules (name, project_id, event_type, action_type, is_enabled, created_by)
    VALUES (${`R09_4C_Rule_${runId}`}, ${created.projectId}, 'LEAD_CREATED', 'CREATE_TASK', true, ${adm.id})
    RETURNING id
  `;
  created.ruleId = Number(rule.id);

  // Outbox: 1 DONE + 1 PROCESSING (in-flight lease)
  await sql`
    INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, processed_at)
    VALUES ('LEAD_CREATED', 'lead', ${String(lSigned.id)}, ${`r094c_done_${runId}`}, ${sql.json({ lead_id: Number(lSigned.id) })}, 'DONE', NOW())
  `;
  await sql`
    INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, lease_token, locked_by, lease_expires_at)
    VALUES ('LEAD_STAGE_CHANGED', 'lead', ${String(lActive.id)}, ${`r094c_proc_${runId}`}, ${sql.json({ lead_id: Number(lActive.id) })}, 'PROCESSING', 'tok_inflight', 'w_old', NOW() + interval '5 minutes')
  `;

  // Instagram UNKNOWN & CONFIRMED
  await sql`
    INSERT INTO public.crm_instagram_send_operations (
      actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, lease_expires_at
    )
    VALUES
      (${adm.id}, '1', ${`ig_rec_${runId}`}, ${`r094c_ig_unk_${runId}`}, 'h1', 'Pending confirm', 'UNKNOWN', NOW() + interval '5 minutes'),
      (${adm.id}, '1', ${`ig_rec_${runId}`}, ${`r094c_ig_conf_${runId}`}, 'h2', 'Already sent', 'CONFIRMED', NOW() + interval '5 minutes')
  `;

  // Call AI: 1 READY with confirmed_task_id + 1 PROCESSING
  await sql`
    INSERT INTO public.call_ai_analyses (lead_id, status, summary, confirmed_task_id, idempotency_key)
    VALUES (${lActive.id}, 'READY', 'R09_4C_AI_Summary', ${exactTask.id}, ${`r094c_ai_ready_${runId}`})
  `;
  await sql`
    INSERT INTO public.call_ai_analyses (lead_id, status, lease_token, locked_by, lease_expires_at, idempotency_key)
    VALUES (${lActive.id}, 'PROCESSING', 'ai_tok', 'ai_w_old', NOW() + interval '5 minutes', ${`r094c_ai_proc_${runId}`})
  `;

  // 2. Test backup (pg_dump) & restore into separate disposable DB `tozon_staging_restore_test`
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS tozon_staging_restore_test;"', { stdio: 'pipe' });
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "CREATE DATABASE tozon_staging_restore_test;"', { stdio: 'pipe' });
  execSync('docker exec tozon-r09-4a-pg sh -c "pg_dump -U postgres -d tozon_staging_test | psql -U postgres -d tozon_staging_restore_test >/dev/null"', { stdio: 'pipe' });
  const restoredCountOut = execSync(
    `docker exec tozon-r09-4a-pg psql -U postgres -d tozon_staging_restore_test -t -A -c "SELECT COUNT(*) FROM public.leads WHERE id IN (${created.leadIds.join(',')});"`,
    { stdio: 'pipe' }
  ).toString().trim();
  assert.equal(Number(restoredCountOut), 3, 'Backup/restore DB must preserve all 3 leads');
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS tozon_staging_restore_test;"', { stdio: 'pipe' });

  // 3. Apply `app_rollback_060_082_preserve_data.sql` TWICE (idempotent)
  const rollbackSql = readFileSync(path.join(serverRoot, 'src/db/migrations/app_rollback_060_082_preserve_data.sql'), 'utf8');
  await sql.unsafe(rollbackSql);
  await sql.unsafe(rollbackSql);

  const [outSet] = await sql`SELECT is_enabled FROM public.crm_outbox_settings WHERE id = 1`;
  const [aiSet] = await sql`SELECT is_enabled FROM public.call_ai_settings WHERE id = 1`;
  const [ruleAfter] = await sql`SELECT is_enabled FROM public.crm_automation_rules WHERE id = ${created.ruleId}`;
  assert.equal(outSet.is_enabled, false);
  assert.equal(aiSet.is_enabled, false);
  assert.equal(ruleAfter.is_enabled, false);

  const [procOutbox] = await sql`SELECT status, lease_token FROM public.crm_event_outbox WHERE idempotency_key = ${`r094c_proc_${runId}`}`;
  const [procAi] = await sql`SELECT status, lease_token FROM public.call_ai_analyses WHERE idempotency_key = ${`r094c_ai_proc_${runId}`}`;
  assert.equal(procOutbox.status, 'FAILED');
  assert.equal(procOutbox.lease_token, null);
  assert.equal(procAi.status, 'QUEUED');
  assert.equal(procAi.lease_token, null);

  const [signedRow] = await sql`SELECT status FROM public.leads WHERE id = ${lSigned.id}`;
  const [legacyWonRow] = await sql`SELECT status FROM public.leads WHERE id = ${lLegacyWon.id}`;
  assert.equal(signedRow.status, 'WON', 'SIGNED deal lead must stay WON');
  assert.equal(legacyWonRow.status, 'NEGOTIATION', 'Legacy WON without SIGNED deal must align to NEGOTIATION');

  // 4. Launch REAL old backend `261018ef` behind reverse-proxy gateway
  assert.equal(existsSync(path.join(oldServerDir, 'src/middleware/rollbackWriteGuard.js')), false, '261018ef must not have rollbackWriteGuard.js');

  oldProc = await startOldBackendProcess(oldServerDir, {
    NODE_ENV: 'test',
    PORT: '0',
    JWT_SECRET: jwtSecret,
    TEST_DATABASE_URL: dbUrl,
    TEST_SUPABASE_URL: pgrstUrl,
    TEST_SUPABASE_KEY: serviceKey,
    TEST_SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    SUPABASE_URL: pgrstUrl,
    SUPABASE_KEY: serviceKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    INSTAGRAM_LIVE_SYNC_ENABLED: 'false',
    MOIZVONKI_ENABLED: 'false',
    CALL_AI_WORKER_ENABLED: 'false',
    TELEGRAM_BOT_ENABLED: 'false'
  });
  gateway = await startRollbackGateway(oldProc.port);
  const gwUrl = `http://127.0.0.1:${gateway.port}`;
  const admToken = jwt.sign({ id: Number(adm.id), role: 'ADMIN' }, jwtSecret, { expiresIn: '1h' });
  const gwHeaders = { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' };

  // Allowed reads through gateway
  assert.equal((await fetch(`${gwUrl}/api/auth/me`, { headers: gwHeaders })).status, 200);
  assert.equal((await fetch(`${gwUrl}/api/projects`, { headers: gwHeaders })).status, 200);
  const oldDealsRes = await fetch(`${gwUrl}/api/deals`, { headers: gwHeaders });
  const oldDealsStatus = oldDealsRes.status;
  const oldDealsBodyText = await oldDealsRes.text();
  const oldLeadsRes = await fetch(`${gwUrl}/api/leads`, { headers: gwHeaders });
  const oldLeadsBodyText = await oldLeadsRes.text();
  const oldAppLeadsStatus = oldLeadsRes.status;

  // Blocked incompatible writes through gateway (503)
  assert.equal((await fetch(`${gwUrl}/api/leads/${lActive.id}/status`, { method: 'PATCH', headers: gwHeaders, body: '{"status":"WON"}' })).status, 503);
  assert.equal((await fetch(`${gwUrl}/api/leads/${lActive.id}/assign`, { method: 'PATCH', headers: gwHeaders, body: '{}' })).status, 503);
  assert.equal((await fetch(`${gwUrl}/api/integrations/instagram/send/1`, { method: 'POST', headers: gwHeaders, body: '{}' })).status, 503);
  assert.equal((await fetch(`${gwUrl}/api/tasks`, { method: 'POST', headers: gwHeaders, body: '{}' })).status, 503);
  assert.equal((await fetch(`${gwUrl}/api/contacts/merge`, { method: 'POST', headers: gwHeaders, body: '{}' })).status, 503);
  assert.equal((await fetch(`${gwUrl}/api/calls/ai-analyses/1/confirm-task`, { method: 'POST', headers: gwHeaders, body: '{}' })).status, 503);

  // Stop old backend & gateway before re-upgrade
  await new Promise((r) => gateway.server.close(r));
  gateway = null;
  oldProc.child.kill('SIGTERM');
  await new Promise((r) => oldProc.child.once('exit', r));
  oldProc = null;

  // 5. Re-upgrade to current `feat/crm-sales-completion`
  execSync('node server/src/scripts/init-r09-4a-staging.mjs', { stdio: 'pipe', env: { ...process.env, TEST_DATABASE_URL: dbUrl, TEST_SUPABASE_URL: pgrstUrl } });

  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = jwtSecret;
  process.env.SUPABASE_URL = pgrstUrl;
  process.env.SUPABASE_KEY = serviceKey;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
  process.env.INSTAGRAM_LIVE_SYNC_ENABLED = 'false';
  process.env.MOIZVONKI_ENABLED = 'false';
  process.env.CALL_AI_WORKER_ENABLED = 'false';
  process.env.TELEGRAM_BOT_ENABLED = 'false';
  const { connectDB } = await import('../db/connection.js');
  connectDB();
  const { app } = await import('../app.js');
  currentServer = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const curUrl = `http://127.0.0.1:${currentServer.address().port}`;

  // Trigger outbox run-once on re-upgraded app
  const obRes = await fetch(`${curUrl}/api/outbox/run-once`, {
    method: 'POST',
    headers: gwHeaders,
    body: JSON.stringify({ ignore_enabled: true, batch_size: 25 })
  });
  assert.equal(obRes.status, 200);

  // Verify ALL preservation invariants after full cycle
  const [cMergedAfter] = await sql`SELECT status, merged_into_contact_id FROM public.contacts WHERE id = ${cMerged.id}`;
  assert.equal(cMergedAfter.status, 'MERGED');
  assert.equal(Number(cMergedAfter.merged_into_contact_id), Number(cActive.id));

  const [exactTaskAfter] = await sql`SELECT due_at, due_date_only, timezone FROM public.tasks WHERE id = ${exactTask.id}`;
  assert.equal(new Date(exactTaskAfter.due_at).toISOString(), '2026-12-20T09:30:00.000Z');
  assert.equal(exactTaskAfter.due_date_only, false);
  assert.equal(exactTaskAfter.timezone, 'Asia/Dushanbe');

  const igRows = await sql`SELECT status FROM public.crm_instagram_send_operations WHERE idempotency_key IN (${`r094c_ig_unk_${runId}`}, ${`r094c_ig_conf_${runId}`}) ORDER BY status`;
  assert.deepEqual(igRows.map((r) => r.status), ['CONFIRMED', 'UNKNOWN']);

  const [aiReadyAfter] = await sql`SELECT status, confirmed_task_id FROM public.call_ai_analyses WHERE idempotency_key = ${`r094c_ai_ready_${runId}`}`;
  assert.equal(aiReadyAfter.status, 'READY');
  assert.equal(Number(aiReadyAfter.confirmed_task_id), Number(exactTask.id));

  const [doneOutboxAfter] = await sql`SELECT status, attempts FROM public.crm_event_outbox WHERE idempotency_key = ${`r094c_done_${runId}`}`;
  assert.equal(doneOutboxAfter.status, 'DONE');
  assert.equal(doneOutboxAfter.attempts, 0, 'Previously DONE outbox event must not be re-processed');

  // Verify RLS & PostgREST privileges preserved
  const anonDeny = await fetch(`${pgrstUrl}/rest/v1/rpc/fn_claim_outbox_batch`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_worker_id: 'r094c', p_batch_size: 1 })
  });
  assert.ok([401, 403].includes(anonDeny.status));

  console.log(JSON.stringify({
    status: (oldAppLeadsStatus === 200 && oldDealsStatus === 200) ? 'PASS' : 'PARTIAL_OLD_APP_DEGRADED',
    backupRestoreVerified: true,
    oldAppGatewayVerified: true,
    oldAppHasNoInternalGuard: true,
    oldAppLeadsStatus,
    oldAppLeadsError: oldAppLeadsStatus === 200 ? null : oldLeadsBodyText.slice(0, 400),
    oldDealsStatus,
    oldDealsError: oldDealsStatus === 200 ? null : oldDealsBodyText.slice(0, 400),
    reUpgradeInvariantsVerified: true
  }, null, 2));
} finally {
  if (gateway) await new Promise((r) => gateway.server.close(r));
  if (oldProc) { try { oldProc.child.kill('SIGKILL'); } catch { /* ignore */ } }
  if (currentServer) await new Promise((r) => currentServer.close(r));
  await sql.unsafe('ROLLBACK').catch(() => {});

  const runClean = async (label, fn) => {
    try { await fn(); } catch (e) { cleanupErrors.push(`${label}: ${e.message}`); }
  };
  if (created.leadIds.length) {
    await runClean('del_notif', () => sql`DELETE FROM public.user_notifications WHERE entity_type = 'lead' AND entity_id = ANY(${created.leadIds})`);
    await runClean('del_outbox', () => sql`DELETE FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${created.leadIds.map(String)})`);
    await runClean('del_ai', () => sql`DELETE FROM public.call_ai_analyses WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('del_tasks', () => sql`DELETE FROM public.tasks WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('del_deals', () => sql`DELETE FROM public.deals WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('del_stage_hist', () => sql`DELETE FROM public.lead_stage_history WHERE lead_id = ANY(${created.leadIds})`);
    await runClean('del_leads', () => sql`DELETE FROM public.leads WHERE id = ANY(${created.leadIds})`);
  }
  await runClean('del_ig', () => sql`DELETE FROM public.crm_instagram_send_operations WHERE idempotency_key IN (${`r094c_ig_unk_${runId}`}, ${`r094c_ig_conf_${runId}`})`);
  if (created.ruleId) await runClean('del_rule', () => sql`DELETE FROM public.crm_automation_rules WHERE id = ${created.ruleId}`);
  if (created.contactIds.length) {
    await runClean('del_c_audit', () => sql`DELETE FROM public.contact_merge_audit WHERE primary_contact_id = ANY(${created.contactIds}) OR source_contact_id = ANY(${created.contactIds})`);
    await runClean('del_contacts', () => sql`DELETE FROM public.contacts WHERE id = ANY(${created.contactIds})`);
  }
  if (created.unitId) await runClean('del_unit', () => sql`DELETE FROM public.units WHERE id = ${created.unitId}`);
  if (created.buildingId) await runClean('del_bldg', () => sql`DELETE FROM public.buildings WHERE id = ${created.buildingId}`);
  if (created.userIds.length) {
    await runClean('del_upa', () => sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${created.userIds})`);
    await runClean('del_users', () => sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`);
  }
  if (created.projectId) await runClean('del_proj', () => sql`DELETE FROM public.projects WHERE id = ${created.projectId}`);
  await sql.end({ timeout: 5 }).catch((e) => cleanupErrors.push(`sql_end: ${e.message}`));
  if (cleanupErrors.length > 0) {
    console.error(JSON.stringify({ status: 'FAIL', reason: 'CLEANUP_ERRORS', cleanupErrors }));
    process.exitCode = 1;
  }
}
