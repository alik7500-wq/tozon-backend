/**
 * R09.4A: Isolated Staging Smoke Verification (PostgreSQL + PostgREST + Backend API).
 *
 * Verifies:
 *   1. Safety guard (refuses production ref `yeslzrrcwgcqfxhgbrqk`, exits 2 NOT_RUN when staging env missing)
 *   2. PostgreSQL <-> PostgREST consistency & PostgREST schema cache reload (`NOTIFY pgrst, 'reload schema'`)
 *   3. Presence of real schema objects from migrations 060-082
 *   4. Backend startup (`NODE_ENV=test`, external Meta/SMS/Telegram/Moizvonki/OpenAI disabled)
 *   5. Auth, lead list, lead card, atomic stage transition + 409 version conflict
 *   6. Outbox enqueue + `POST /api/outbox/run-once` (`ignore_enabled: true`) + real effect
 *   7. PostgREST RPC positive (`service_role`) and negative (`anon`, `authenticated` 401/403, not 404)
 *   8. Full cleanup of synthetic records in `finally`
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';

function checkEnv() {
  const sources = [
    process.env.TEST_DATABASE_URL,
    process.env.TEST_SUPABASE_URL,
    process.env.DATABASE_URL,
    process.env.SUPABASE_URL
  ].filter(Boolean);
  for (const s of sources) {
    if (String(s).includes(PRODUCTION_PROJECT_REF)) {
      return { ok: false, reason: 'FATAL_PRODUCTION_REFERENCE_DETECTED' };
    }
  }
  if (!process.env.TEST_DATABASE_URL || !process.env.TEST_SUPABASE_URL || !process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || !process.env.TEST_SUPABASE_ANON_KEY || !process.env.TEST_AUTHENTICATED_JWT) {
    return {
      ok: false,
      reason: 'Missing isolated staging PostgreSQL/PostgREST env (TEST_DATABASE_URL, TEST_SUPABASE_URL, TEST_SUPABASE_SERVICE_ROLE_KEY, TEST_SUPABASE_ANON_KEY, TEST_AUTHENTICATED_JWT)'
    };
  }
  return { ok: true };
}

const envCheck = checkEnv();
if (!envCheck.ok) {
  console.log(JSON.stringify({ status: 'NOT_RUN', reason: envCheck.reason }, null, 2));
  process.exit(2);
}

const sql = postgres(process.env.TEST_DATABASE_URL, { max: 4, connection: { statement_timeout: 15000 } });
const pgrstBase = process.env.TEST_SUPABASE_URL.replace(/\/$/, '');
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.TEST_SUPABASE_ANON_KEY;
const authJwt = process.env.TEST_AUTHENTICATED_JWT;

const runId = crypto.randomBytes(4).toString('hex');
const jwtSecret = process.env.JWT_SECRET || `r09_4a_jwt_${runId}`;
let server = null;
const created = { projectId: null, userIds: [], leadId: null };

try {
  // 1. Reload PostgREST schema cache & verify 060-082 objects exist
  await sql`NOTIFY pgrst, 'reload schema'`;
  const [{ fn_count }] = await sql`
    SELECT COUNT(*)::int AS fn_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'fn_assign_lead_atomic',
        'fn_transition_lead_stage_atomic',
        'fn_claim_outbox_batch',
        'fn_set_user_project_access',
        'fn_claim_call_ai_batch',
        'fn_confirm_call_ai_task'
      )
  `;
  assert.equal(fn_count, 6, 'Migrations 060-082 RPC functions must be present in public schema');

  // 2. Seed synthetic project, users, project access, lead
  const [proj] = await sql`INSERT INTO public.projects (name) VALUES (${`R09_4A_${runId}_Proj`}) RETURNING id`;
  created.projectId = Number(proj.id);

  // Verify direct SQL and PostgREST see the same DB
  const pgrstProjRes = await fetch(`${pgrstBase}/rest/v1/projects?id=eq.${created.projectId}&select=id,name`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  });
  assert.equal(pgrstProjRes.status, 200);
  const pgrstProj = await pgrstProjRes.json();
  assert.equal(pgrstProj.length, 1, 'PostgREST and direct SQL must see the same project row');

  const [admin] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, all_projects_access)
    VALUES (${`R09_4A_Admin_${runId}`}, ${`r09_4a_adm_${runId}@example.test`}, '$2b$10$syntheticplaceholder00000000000000000000000000', 'ADMIN', 1, TRUE)
    RETURNING id
  `;
  created.userIds.push(Number(admin.id));

  const [lead] = await sql`
    INSERT INTO public.leads (full_name, phone, source, status, stage, interested_project_id, responsible_user_id)
    VALUES (${`R09_4A_Lead_${runId}`}, '+992997000001', 'WEBSITE', 'NEW', 'NEW', ${created.projectId}, ${admin.id})
    RETURNING id, version
  `;
  created.leadId = Number(lead.id);

  // 3. Start backend app in isolated test mode
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = jwtSecret;
  process.env.SUPABASE_URL = pgrstBase;
  process.env.SUPABASE_KEY = serviceKey;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
  process.env.INSTAGRAM_LIVE_SYNC_ENABLED = 'false';
  process.env.MOIZVONKI_ENABLED = 'false';
  process.env.CALL_AI_WORKER_ENABLED = 'false';
  process.env.TELEGRAM_BOT_ENABLED = 'false';

  const { connectDB } = await import('../db/connection.js');
  connectDB();
  const { app } = await import('../app.js');
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ id: Number(admin.id), role: 'ADMIN' }, jwtSecret, { expiresIn: '1h' });
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // 4. Auth, list, card
  const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers });
  assert.equal(meRes.status, 200);
  const listRes = await fetch(`${baseUrl}/api/leads?limit=10`, { headers });
  assert.equal(listRes.status, 200);
  const cardRes = await fetch(`${baseUrl}/api/leads/${created.leadId}`, { headers });
  assert.equal(cardRes.status, 200);

  // 5. Atomic stage transition + 409 conflict
  const stOk = await fetch(`${baseUrl}/api/leads/${created.leadId}/status`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ stage: 'IN_PROGRESS', expected_version: Number(lead.version || 1) })
  });
  assert.equal(stOk.status, 200);
  const stConflict = await fetch(`${baseUrl}/api/leads/${created.leadId}/status`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ stage: 'NEGOTIATION', expected_version: Number(lead.version || 1) })
  });
  assert.equal(stConflict.status, 409);

  // 6. Outbox run-once + effect
  const outboxRes = await fetch(`${baseUrl}/api/outbox/run-once`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ignore_enabled: true, batch_size: 10 })
  });
  assert.equal(outboxRes.status, 200);
  const outboxJson = await outboxRes.json();
  assert.ok(Number(outboxJson?.data?.done || 0) >= 1, 'Outbox run-once must process at least 1 event');

  // 7. PostgREST RPC positive (service_role) & negative (anon, authenticated -> 401/403, not 404)
  const rpcPayload = JSON.stringify({ p_batch_size: 1, p_ignore_enabled: false });
  const posRpc = await fetch(`${pgrstBase}/rest/v1/rpc/fn_claim_outbox_batch`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
    body: rpcPayload
  });
  assert.ok([200, 204].includes(posRpc.status), `service_role RPC must succeed, got ${posRpc.status}`);

  for (const [roleName, bearer] of [['anon', anonKey], ['authenticated', authJwt]]) {
    const negRpc = await fetch(`${pgrstBase}/rest/v1/rpc/fn_claim_outbox_batch`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: rpcPayload
    });
    assert.ok([401, 403].includes(negRpc.status), `${roleName} RPC must return 401/403 (not ${negRpc.status})`);
  }

  console.log(JSON.stringify({ status: 'PASS', runId, stageConflictVerified: true, outboxDone: outboxJson?.data?.done }, null, 2));
} finally {
  if (server) await new Promise((r) => server.close(r));
  if (created.leadId) {
    await sql`DELETE FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ${String(created.leadId)}`.catch(() => {});
    await sql`DELETE FROM public.tasks WHERE lead_id = ${created.leadId}`.catch(() => {});
    await sql`DELETE FROM public.lead_stage_history WHERE lead_id = ${created.leadId}`.catch(() => {});
    await sql`DELETE FROM public.leads WHERE id = ${created.leadId}`.catch(() => {});
  }
  if (created.userIds.length) {
    await sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`.catch(() => {});
  }
  if (created.projectId) {
    await sql`DELETE FROM public.projects WHERE id = ${created.projectId}`.catch(() => {});
  }
  await sql.end({ timeout: 5 }).catch(() => {});
}
