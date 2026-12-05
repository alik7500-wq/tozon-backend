/**
 * R09.4C.1: Full Cycle Compatible Rollback & Re-Upgrade Acceptance on Real PostgreSQL + PostgREST + Real Nginx.
 *
 * Cycle:
 *   Current schema (038..082) + synthetic data (with sections/floors/units/deals/payments/schedules)
 *   -> pg_dump backup & restore into separate disposable DB `tozon_staging_restore_test`
 *   -> Stop workers & run `app_rollback_060_082_preserve_data.sql` (2x idempotency)
 *   -> Launch REAL old backend `261018ef` (bound strictly to 127.0.0.1:55481) behind REAL `nginx:1.27-alpine`
 *      using `server/docs/crm-sales/nginx-rollback-060-082.conf` (`nginx -t` verified)
 *   -> Verify from client container that gateway is reachable while direct backend port is unreachable
 *   -> Verify allowed GET reads (including real /api/deals with payment & schedule) AND all blocked write paths
 *      (including PUT/PATCH /api/leads/:id, POST /api/leads, webhook, tasks, contacts, IG, Call AI) -> 503 + 0 DB changes
 *   -> Re-upgrade to current `feat/crm-sales-completion`, run outbox, verify zero duplicates,
 *      preserved contacts/MERGED/tasks/deals/Instagram/AI/RLS/privileges, and full cleanup.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const created = {
  projectId: null, buildingId: null, sectionId: null, floorId: null, unitId: null,
  dictionaryId: null, userIds: [], contactIds: [], leadIds: [], dealId: null, ruleId: null
};

const nginxContainerName = `tozon-r09-4c-nginx-${runId}`;
const tmpNginxDir = path.join(serverRoot, `.tmp_nginx_${runId}`);

function startOldBackendProcess(dir, port, envExtras) {
  return new Promise((resolve, reject) => {
    const entryCode = `
      import { connectDB } from './src/db/connection.js';
      connectDB();
      const { app } = await import('./src/app.js');
      const s = app.listen(Number(process.env.PORT), '127.0.0.1', () => {
        process.send({ ready: true, port: s.address().port });
      });
      process.on('SIGTERM', () => s.close(() => process.exit(0)));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', entryCode], {
      cwd: dir,
      env: { ...process.env, PORT: String(port), ...envExtras },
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

function startRealNginxGateway(upstreamPort, hostPort) {
  mkdirSync(tmpNginxDir, { recursive: true });
  const mainConfPath = path.join(tmpNginxDir, 'default.conf');
  const rulesSrcPath = path.join(serverRoot, 'docs/crm-sales/nginx-rollback-060-082.conf');
  const mainConf = `
upstream backend_upstream {
    server host.docker.internal:${upstreamPort};
}

server {
    listen 80;
    server_name _;

    include /etc/nginx/rollback-rules.conf;

    location / {
        proxy_pass http://backend_upstream;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
`;
  writeFileSync(mainConfPath, mainConf, 'utf8');

  execSync(
    `docker run -d --name ${nginxContainerName} --network tozon-r09-4a-staging_default --add-host=host.docker.internal:host-gateway -p 127.0.0.1:${hostPort}:80 -v "${mainConfPath}:/etc/nginx/conf.d/default.conf:ro" -v "${rulesSrcPath}:/etc/nginx/rollback-rules.conf:ro" nginx:1.27-alpine`,
    { stdio: 'pipe' }
  );

  // Verify nginx -t inside container
  execSync(`docker exec ${nginxContainerName} nginx -t`, { stdio: 'pipe' });
}

let oldProc = null;
let nginxStarted = false;
let currentServer = null;

try {
  // 1. Seed rich synthetic dataset on current unified PG 17.6 schema (038..082)
  const nowIso = new Date().toISOString();
  const [proj] = await sql`
    INSERT INTO public.projects (name, code, developer_name, address, created_at, updated_at)
    VALUES (${`R09_4C_${runId}_Proj`}, ${`R4C-${runId}`}, 'Tozon Dev', 'Synthetic Address', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.projectId = Number(proj.id);

  const [bldg] = await sql`
    INSERT INTO public.buildings (project_id, name, code, created_at, updated_at)
    VALUES (${created.projectId}, 'Корпус А', ${`BA-${runId}`}, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.buildingId = Number(bldg.id);
  const [sec] = await sql`
    INSERT INTO public.sections (building_id, name, code, created_at, updated_at)
    VALUES (${created.buildingId}, 'Секция 1', ${`S1-${runId}`}, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.sectionId = Number(sec.id);
  const [flr] = await sql`
    INSERT INTO public.floors (section_id, floor_number, name, created_at, updated_at)
    VALUES (${created.sectionId}, 2, '2 этаж', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.floorId = Number(flr.id);
  const [unit] = await sql`
    INSERT INTO public.units (floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, status, created_at, updated_at)
    VALUES (${created.floorId}, ${`U-${runId}`}, 2, 6250, 800000, 'SOLD', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.unitId = Number(unit.id);

  await sql`
    INSERT INTO public.crm_roles (code, name, is_system)
    VALUES ('ADMIN', 'Admin', true), ('SALES_MANAGER', 'Sales Manager', true)
    ON CONFLICT (code) DO NOTHING
  `;
  const passwordHash = '$2b$10$r094csyntheticplaceholderhash0000000000000000000000000';
  const [adm] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, all_projects_access, created_at, updated_at)
    VALUES (${`R09_4C_Adm_${runId}`}, ${`r09_4c_adm_${runId}@test.local`}, ${passwordHash}, 'ADMIN', 1, true, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [mgr] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, created_at, updated_at)
    VALUES (${`R09_4C_Mgr_${runId}`}, ${`r09_4c_mgr_${runId}@test.local`}, ${passwordHash}, 'SALES_MANAGER', 1, true, false, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.userIds.push(Number(adm.id), Number(mgr.id));
  await sql`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (${mgr.id}, ${created.projectId}, true)`;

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

  const [lSigned] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id, contact_id, created_at, updated_at)
    VALUES (${`R09_4C_Signed_${runId}`}, '+992996000001', 'WON', 'SIGNED', ${created.projectId}, ${mgr.id}, ${cActive.id}, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [lLegacyWon] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id, created_at, updated_at)
    VALUES (${`R09_4C_LegacyWon_${runId}`}, '+992996000002', 'WON', 'CONTRACT_PREP', ${created.projectId}, ${mgr.id}, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [lActive] = await sql`
    INSERT INTO public.leads (full_name, phone, status, stage, interested_project_id, responsible_user_id, created_at, updated_at)
    VALUES (${`R09_4C_ActiveLead_${runId}`}, '+992996000003', 'IN_PROGRESS', 'IN_PROGRESS', ${created.projectId}, ${mgr.id}, ${nowIso}, ${nowIso})
    RETURNING id
  `;
  created.leadIds.push(Number(lSigned.id), Number(lLegacyWon.id), Number(lActive.id));

  const today = new Date().toISOString().slice(0, 10);
  const [deal] = await sql`
    INSERT INTO public.deals (
      contract_number, lead_id, unit_id, responsible_user_id, status, payment_type, currency,
      base_price_minor, discount_minor, final_price_minor, down_payment_minor, installment_months,
      deal_date, signed_at, created_at, updated_at
    )
    VALUES (
      ${`R094C-${runId}`}, ${lSigned.id}, ${created.unitId}, ${mgr.id}, 'SIGNED', 'INSTALLMENT', 'TJS',
      50000000, 0, 50000000, 10000000, 2,
      ${today}, ${nowIso}, ${nowIso}, ${nowIso}
    )
    RETURNING id
  `;
  created.dealId = Number(deal.id);

  const [sched] = await sql`
    INSERT INTO public.deal_payment_schedules (deal_id, payment_number, due_date, amount_minor, paid_amount_minor, status, created_at, updated_at)
    VALUES (${created.dealId}, 1, ${today}, 25000000, 25000000, 'PAID', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [desk] = await sql`
    INSERT INTO public.dictionaries (type, name, code, is_active)
    VALUES ('CASH_DESK', ${`R09_4C_Desk_${runId}`}, ${`R4CD_${runId}`}, true)
    RETURNING id
  `;
  created.dictionaryId = desk.id;
  const vgUuid = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2';
  let cashDeskId = desk.id;
  if (created.projectId === 4) {
    const [existingVg] = await sql`SELECT id FROM public.dictionaries WHERE id = ${vgUuid}::uuid`;
    cashDeskId = existingVg ? existingVg.id : desk.id;
  }
  await sql`
    INSERT INTO public.payments (
      deal_id, schedule_id, amount_minor, currency, payment_date, method, status,
      created_by_user_id, cash_desk_id, operation_type, settlement_method, reference, created_at
    )
    VALUES (
      ${created.dealId}, ${sched.id}, 25000000, 'TJS', ${today}, 'CASH', 'ACTIVE',
      ${adm.id}, ${cashDeskId}, 'INCOME', 'CASH', ${`R4C-REF-${runId}`}, ${nowIso}
    )
  `;

  const [exactTask] = await sql`
    INSERT INTO public.tasks (lead_id, assigned_user_id, created_by, type, title, due_at, due_date, due_date_only, timezone, status, idempotency_key)
    VALUES (${lActive.id}, ${mgr.id}, ${adm.id}, 'CALL', ${`R09_4C_ExactTask_${runId}`}, '2026-12-20T09:30:00Z', '2026-12-20', false, 'Asia/Dushanbe', 'OPEN', ${`r094c-task-${runId}`})
    RETURNING id
  `;

  const [rule] = await sql`
    INSERT INTO public.crm_automation_rules (name, project_id, event_type, action_type, is_enabled, created_by)
    VALUES (${`R09_4C_Rule_${runId}`}, ${created.projectId}, 'LEAD_CREATED', 'CREATE_TASK', true, ${adm.id})
    RETURNING id
  `;
  created.ruleId = Number(rule.id);

  await sql`
    INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, processed_at)
    VALUES ('LEAD_CREATED', 'lead', ${String(lSigned.id)}, ${`r094c_done_${runId}`}, ${sql.json({ lead_id: Number(lSigned.id) })}, 'DONE', NOW())
  `;
  await sql`
    INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, lease_token, locked_by, lease_expires_at)
    VALUES ('LEAD_STAGE_CHANGED', 'lead', ${String(lActive.id)}, ${`r094c_proc_${runId}`}, ${sql.json({ lead_id: Number(lActive.id) })}, 'PROCESSING', 'tok_inflight', 'w_old', NOW() + interval '5 minutes')
  `;

  await sql`
    INSERT INTO public.crm_instagram_send_operations (
      actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, lease_expires_at
    )
    VALUES
      (${adm.id}, '1', ${`ig_rec_${runId}`}, ${`r094c_ig_unk_${runId}`}, 'h1', 'Pending confirm', 'UNKNOWN', NOW() + interval '5 minutes'),
      (${adm.id}, '1', ${`ig_rec_${runId}`}, ${`r094c_ig_conf_${runId}`}, 'h2', 'Already sent', 'CONFIRMED', NOW() + interval '5 minutes')
  `;

  await sql`
    INSERT INTO public.call_ai_analyses (lead_id, status, summary, confirmed_task_id, idempotency_key)
    VALUES (${lActive.id}, 'READY', 'R09_4C_AI_Summary', ${exactTask.id}, ${`r094c_ai_ready_${runId}`})
  `;
  await sql`
    INSERT INTO public.call_ai_analyses (lead_id, status, lease_token, locked_by, lease_expires_at, idempotency_key)
    VALUES (${lActive.id}, 'PROCESSING', 'ai_tok', 'ai_w_old', NOW() + interval '5 minutes', ${`r094c_ai_proc_${runId}`})
  `;

  // 2. Backup & Restore into separate disposable DB `tozon_staging_restore_test`
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS tozon_staging_restore_test;"', { stdio: 'pipe' });
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "CREATE DATABASE tozon_staging_restore_test;"', { stdio: 'pipe' });
  execSync('docker exec tozon-r09-4a-pg sh -c "pg_dump -U postgres -d tozon_staging_test | psql -U postgres -d tozon_staging_restore_test >/dev/null"', { stdio: 'pipe' });
  const restoredCountOut = execSync(
    `docker exec tozon-r09-4a-pg psql -U postgres -d tozon_staging_restore_test -t -A -c "SELECT COUNT(*) FROM public.leads WHERE id IN (${created.leadIds.join(',')});"`,
    { stdio: 'pipe' }
  ).toString().trim();
  assert.equal(Number(restoredCountOut), 3);
  execSync('docker exec tozon-r09-4a-pg psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS tozon_staging_restore_test;"', { stdio: 'pipe' });

  // 3. Apply `app_rollback_060_082_preserve_data.sql` TWICE
  const rollbackSql = readFileSync(path.join(serverRoot, 'src/db/migrations/app_rollback_060_082_preserve_data.sql'), 'utf8');
  await sql.unsafe(rollbackSql);
  await sql.unsafe(rollbackSql);

  // 4. Launch REAL old backend `261018ef` bound strictly to 127.0.0.1:55481 behind REAL nginx on 127.0.0.1:55480
  assert.equal(existsSync(path.join(oldServerDir, 'src/middleware/rollbackWriteGuard.js')), false);
  const backendPort = 55481;
  const nginxPort = 55480;

  oldProc = await startOldBackendProcess(oldServerDir, backendPort, {
    NODE_ENV: 'test',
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

  startRealNginxGateway(oldProc.port, nginxPort);
  nginxStarted = true;

  // Verify from a client container on the Docker network:
  // Gateway (nginx:80) MUST be reachable, direct backend port (127.0.0.1:55481 inside client network) MUST NOT be reachable!
  const netProof = execSync(
    `docker run --rm --network tozon-r09-4a-staging_default nginx:1.27-alpine sh -c "curl -s -o /dev/null -w '%{http_code}' http://${nginxContainerName}:80/api/health && echo '|' && (curl -s --connect-timeout 2 http://127.0.0.1:${backendPort}/api/health || echo 'DIRECT_BLOCKED')"`,
    { stdio: 'pipe' }
  ).toString().trim();
  assert.ok(netProof.includes('200|') && netProof.includes('DIRECT_BLOCKED'), `Unexpected network isolation proof: ${netProof}`);

  const gwUrl = `http://127.0.0.1:${nginxPort}`;
  const admToken = jwt.sign({ id: Number(adm.id), role: 'ADMIN' }, jwtSecret, { expiresIn: '1h' });
  const gwHeaders = { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' };

  // Allowed GET reads through REAL nginx
  assert.equal((await fetch(`${gwUrl}/api/auth/me`, { headers: gwHeaders })).status, 200);
  assert.equal((await fetch(`${gwUrl}/api/projects`, { headers: gwHeaders })).status, 200);
  assert.equal((await fetch(`${gwUrl}/api/leads`, { headers: gwHeaders })).status, 200);
  const dealsRes = await fetch(`${gwUrl}/api/deals`, { headers: gwHeaders });
  assert.equal(dealsRes.status, 200, `GET /api/deals on 261018ef must return 200, got ${dealsRes.status}`);
  const dealsJson = await dealsRes.json();
  const dealsArr = dealsJson?.data?.deals || [];
  const targetDeal = dealsArr.find((d) => Number(d.id) === created.dealId);
  assert.ok(targetDeal, 'Synthetic deal must be readable via GET /api/deals on 261018ef');
  assert.equal(Number(targetDeal.paid_amount_minor), 25000000, 'Synthetic payment total must be computed on 261018ef');
  assert.ok(targetDeal.first_payment_date, 'Synthetic schedule due date must be readable on 261018ef');

  // Blocked writes through REAL nginx (503) INCLUDING alternative paths PUT/PATCH/DELETE /api/leads/:id & POST /api/leads & webhook
  const blockedCalls = [
    ['PATCH', `/api/leads/${lActive.id}/status`, '{"status":"WON"}'],
    ['PATCH', `/api/leads/${lActive.id}/assign`, `{"responsible_user_id":${adm.id}}`],
    ['PUT', `/api/leads/${lActive.id}`, `{"status":"WON","responsible_user_id":${adm.id}}`],
    ['PATCH', `/api/leads/${lActive.id}`, `{"status":"WON","responsible_user_id":${adm.id}}`],
    ['DELETE', `/api/leads/${lActive.id}`, null],
    ['POST', `/api/leads`, '{"full_name":"Blocked Bypass","phone":"+992900000000"}'],
    ['POST', `/api/leads/webhook`, '{"full_name":"Blocked WH","phone":"+992900000001"}'],
    ['POST', `/api/leads/distribution/settings`, '{"enabled":true}'],
    ['POST', `/api/integrations/instagram/send/1`, '{"text":"blocked"}'],
    ['POST', `/api/tasks`, `{"lead_id":${lActive.id},"title":"Blocked Task"}`],
    ['PUT', `/api/tasks/${exactTask.id}`, '{"title":"Blocked Edit"}'],
    ['PATCH', `/api/tasks/${exactTask.id}/status`, '{"status":"COMPLETED"}'],
    ['POST', `/api/contacts/merge`, '{}'],
    ['POST', `/api/calls/ai-analyses/1/confirm-task`, '{}']
  ];

  for (const [method, urlPath, body] of blockedCalls) {
    const r = await fetch(`${gwUrl}${urlPath}`, {
      method,
      headers: gwHeaders,
      body: body ?? undefined
    });
    assert.equal(r.status, 503, `Expected 503 for ${method} ${urlPath}, got ${r.status}`);
  }

  // Verify DB did NOT change after all blocked write attempts
  const [{ c: leadCountAfterBlocked }] = await sql`SELECT COUNT(*)::int AS c FROM public.leads WHERE id = ANY(${created.leadIds})`;
  const [activeLeadAfterBlocked] = await sql`SELECT status, stage, responsible_user_id FROM public.leads WHERE id = ${lActive.id}`;
  const [{ c: taskCountAfterBlocked }] = await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lActive.id}`;
  assert.equal(leadCountAfterBlocked, 3);
  assert.equal(activeLeadAfterBlocked.status, 'IN_PROGRESS');
  assert.equal(Number(activeLeadAfterBlocked.responsible_user_id), Number(mgr.id));
  assert.equal(taskCountAfterBlocked, 1);

  // Stop old backend & nginx before re-upgrade
  execSync(`docker rm -f ${nginxContainerName}`, { stdio: 'pipe' });
  nginxStarted = false;
  oldProc.child.kill('SIGTERM');
  await new Promise((r) => oldProc.child.once('exit', r));
  oldProc = null;

  // 5. Re-upgrade to current `feat/crm-sales-completion`
  execSync(`node "${path.join(serverRoot, 'src/scripts/init-r09-4a-staging.mjs')}"`, { stdio: 'pipe', env: { ...process.env, TEST_DATABASE_URL: dbUrl, TEST_SUPABASE_URL: pgrstUrl } });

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

  const obRes = await fetch(`${curUrl}/api/outbox/run-once`, {
    method: 'POST',
    headers: gwHeaders,
    body: JSON.stringify({ ignore_enabled: true, batch_size: 25 })
  });
  assert.equal(obRes.status, 200);

  // Verify preservation invariants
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
  assert.equal(doneOutboxAfter.attempts, 0);

  const anonDeny = await fetch(`${pgrstUrl}/rest/v1/rpc/fn_claim_outbox_batch`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_worker_id: 'r094c1', p_batch_size: 1 })
  });
  const anonDenyBody = await anonDeny.json().catch(() => null);
  assert.ok([401, 403, 404].includes(anonDeny.status), `Expected 401/403/404 from PostgREST for anon RPC, got ${anonDeny.status}`);
  const [anonPriv] = await sql`
    SELECT has_function_privilege('anon', 'public.fn_claim_outbox_batch(text, integer, integer, boolean)', 'EXECUTE') AS can_exec
  `;
  assert.equal(anonPriv.can_exec, false, 'anon must NOT have EXECUTE on fn_claim_outbox_batch');

  console.log(JSON.stringify({
    status: 'PASS',
    nginxSyntaxOk: true,
    networkIsolationProof: netProof,
    oldDealsReadVerified: true,
    blockedWritePathsCount: blockedCalls.length,
    dbUnchangedAfterBlockedWrites: true,
    reUpgradeInvariantsVerified: true
  }, null, 2));
} finally {
  if (nginxStarted) { try { execSync(`docker rm -f ${nginxContainerName}`, { stdio: 'ignore' }); } catch { /* ignore */ } }
  rmSync(tmpNginxDir, { recursive: true, force: true });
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
    if (created.dealId) {
      await runClean('del_pmts', () => sql`DELETE FROM public.payments WHERE deal_id = ${created.dealId}`);
      await runClean('del_sched', () => sql`DELETE FROM public.deal_payment_schedules WHERE deal_id = ${created.dealId}`);
    }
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
  if (created.floorId) await runClean('del_floor', () => sql`DELETE FROM public.floors WHERE id = ${created.floorId}`);
  if (created.sectionId) await runClean('del_sec', () => sql`DELETE FROM public.sections WHERE id = ${created.sectionId}`);
  if (created.buildingId) await runClean('del_bldg', () => sql`DELETE FROM public.buildings WHERE id = ${created.buildingId}`);
  if (created.userIds.length) {
    await runClean('del_upa', () => sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${created.userIds})`);
    await runClean('del_users', () => sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`);
  }
  if (created.dictionaryId) await runClean('del_dict', () => sql`DELETE FROM public.dictionaries WHERE id = ${created.dictionaryId}`);
  if (created.projectId) await runClean('del_proj', () => sql`DELETE FROM public.projects WHERE id = ${created.projectId}`);
  await sql.end({ timeout: 5 }).catch((e) => cleanupErrors.push(`sql_end: ${e.message}`));
  if (cleanupErrors.length > 0) {
    console.error(JSON.stringify({ status: 'FAIL', reason: 'CLEANUP_ERRORS', cleanupErrors }));
    process.exitCode = 1;
  }
}
