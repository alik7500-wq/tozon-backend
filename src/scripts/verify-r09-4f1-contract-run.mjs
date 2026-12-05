/**
 * R09.4F.1 Short Contract Run on Unified PostgreSQL 17.6 + PostgREST Staging.
 *
 * Verifies:
 *   1. Exact `tozon_internal.customer_pko_counter` structure & RLS/ACL
 *   2. Unified 2x baseline seeding (>= 2x of all 8 confirmed prod tables)
 *   3. Lead creation, assignment, stage transition (IN_PROGRESS), and CAS version conflict
 *   4. Task creation under real NOT NULL constraints
 *   5. Deal, payment schedule, and payment with real production triggers (guard triggers active)
 *   6. Outbox claim + atomic effect + completion with zero duplicate events/effects
 *   7. PostgREST: allowed service_role RPC vs anon/authenticated denials on 060-082 tables & RPCs
 *   8. Full cleanup verification (0 leftover synthetic rows)
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import {
  checkEnvironmentSafety,
  cleanupSyntheticDataset,
  parseLoadConfig,
  seedSyntheticDataset
} from './load-test-gap09-n02.mjs';

const safety = checkEnvironmentSafety(process.env);
if (!safety.ok) {
  console.error(JSON.stringify({ status: safety.status, reason: safety.reason }, null, 2));
  process.exit(safety.exitCode || 1);
}

const pgrstUrl = (process.env.TEST_SUPABASE_URL || 'http://127.0.0.1:55433').replace(/\/$/, '');
const pgrstSecret = process.env.PGRST_JWT_SECRET || 'tozon_r09_4a_staging_jwt_secret_at_least_32_chars';
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || jwt.sign({ role: 'service_role', iss: 'postgrest' }, pgrstSecret, { expiresIn: '1h' });
const anonKey = jwt.sign({ role: 'anon', iss: 'postgrest' }, pgrstSecret, { expiresIn: '1h' });
const authKey = jwt.sign({ role: 'authenticated', iss: 'postgrest', sub: '1' }, pgrstSecret, { expiresIn: '1h' });

const sql = postgres(process.env.TEST_DATABASE_URL, { max: 4 });
const runId = crypto.randomBytes(4).toString('hex');
const config = parseLoadConfig(process.env, ['--base-leads', '125', '--scale', '2', '--projects', '4', '--managers', '20']);
const tracker = {
  projectIds: [],
  buildingIds: [],
  sectionIds: [],
  floorIds: [],
  unitIds: [],
  dealIds: [],
  scheduleIds: [],
  paymentIds: [],
  salesPlanIds: [],
  dictionaryIds: [],
  managerUsers: [],
  leadIds: [],
  taskIds: [],
  commIds: [],
  stageHistoryIds: [],
  assignHistoryIds: []
};

const outArgIdx = process.argv.indexOf('--out');
const outPath = outArgIdx !== -1 ? process.argv[outArgIdx + 1] : null;

try {
  // 1. Verify customer_pko_counter exact structure, owner, RLS, and privileges
  const [pkoMeta] = await sql`
    SELECT
      c.relrowsecurity AS rls_enabled,
      c.relforcerowsecurity AS force_rls,
      pg_get_userbyid(c.relowner) AS owner
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'tozon_internal' AND c.relname = 'customer_pko_counter'
  `;
  const pkoCols = await sql`
    SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'tozon_internal' AND table_name = 'customer_pko_counter'
    ORDER BY ordinal_position
  `;
  const pkoPrivs = await sql`
    SELECT grantee, privilege_type
    FROM information_schema.role_table_grants
    WHERE table_schema = 'tozon_internal' AND table_name = 'customer_pko_counter'
    ORDER BY grantee, privilege_type
  `;
  const [pkoRow] = await sql`SELECT id, last_number FROM tozon_internal.customer_pko_counter WHERE id = 1`;

  // 2. Seed unified 2x dataset
  await seedSyntheticDataset(sql, runId, config, tracker);

  const [seededCounts] = await sql`
    SELECT
      (SELECT COUNT(*)::int FROM public.projects WHERE id = ANY(${tracker.projectIds})) AS projects,
      (SELECT COUNT(*)::int FROM public.users WHERE id = ANY(${tracker.managerUsers.map((u) => u.id)})) AS users,
      (SELECT COUNT(*)::int FROM public.sales_plans WHERE id = ANY(${tracker.salesPlanIds})) AS sales_plans,
      (SELECT COUNT(*)::int FROM public.leads WHERE id = ANY(${tracker.leadIds})) AS leads,
      (SELECT COUNT(*)::int FROM public.tasks WHERE id = ANY(${tracker.taskIds})) AS tasks,
      (SELECT COUNT(*)::int FROM public.deals WHERE id = ANY(${tracker.dealIds})) AS deals,
      (SELECT COUNT(*)::int FROM public.lead_assignment_history WHERE id = ANY(${tracker.assignHistoryIds})) AS lead_assignment_history,
      (SELECT COUNT(*)::int FROM public.user_notifications WHERE entity_type = 'lead' AND entity_id = ANY(${tracker.leadIds})) AS user_notifications
  `;

  const adminUser = tracker.managerUsers.find((u) => u.role === 'ADMIN');
  const repUser = tracker.managerUsers.find((u) => u.role === 'SALES_MANAGER' && u.allowedProjectId === tracker.projectIds[0])
    || tracker.managerUsers.find((u) => u.role === 'SALES_MANAGER');

  // 3. Lead creation, assignment, stage transition, and CAS version conflict
  const nowIso = new Date().toISOString();
  const [cLead] = await sql`
    INSERT INTO public.leads (full_name, phone, source, status, stage, interested_project_id, created_at, updated_at)
    VALUES (${`GAP09_${runId}_ContractLead`}, '+992900777888', 'WEBSITE', 'NEW', 'NEW', ${repUser.allowedProjectId}, ${nowIso}, ${nowIso})
    RETURNING id, version
  `;
  tracker.leadIds.push(Number(cLead.id));

  const [assignOk] = await sql`
    SELECT public.fn_assign_lead_atomic(${cLead.id}::bigint, ${repUser.id}::bigint, ${adminUser.id}::bigint, 'R09.4F.1 contract', 150, true, ${cLead.version}::int) AS res
  `;
  const [stageOk] = await sql`
    SELECT public.fn_update_lead_stage_atomic(${cLead.id}::bigint, 'IN_PROGRESS'::varchar, NULL::varchar, 'Contract stage'::text, ${repUser.id}::bigint, ${Number(assignOk.res.version)}::int) AS res
  `;
  const [versionConflict] = await sql`
    SELECT public.fn_update_lead_stage_atomic(${cLead.id}::bigint, 'NEGOTIATION'::varchar, NULL::varchar, 'Stale version'::text, ${repUser.id}::bigint, ${Number(cLead.version)}::int) AS res
  `;

  // 4. Task creation
  const dueAt = new Date(Date.now() + 86400000);
  const [cTask] = await sql`
    INSERT INTO public.tasks (lead_id, assigned_user_id, created_by, type, priority, title, due_date, due_at, status)
    VALUES (${cLead.id}, ${repUser.id}, ${adminUser.id}, 'CALL', 'HIGH', ${`GAP09_${runId}_ContractTask`}, ${dueAt.toISOString().slice(0, 10)}, ${dueAt}, 'OPEN')
    RETURNING id
  `;
  tracker.taskIds.push(Number(cTask.id));

  // 5. Deal, schedule, and payment with real production triggers
  const [cUnit] = await sql`
    INSERT INTO public.units (floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, status, created_at, updated_at)
    VALUES (${tracker.floorIds[0]}, ${`G09-C-${runId}`}, 2, 6500, 1000000, 'AVAILABLE', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  tracker.unitIds.push(Number(cUnit.id));

  const [cDeal] = await sql`
    INSERT INTO public.deals (
      contract_number, lead_id, unit_id, responsible_user_id, status, payment_type, currency,
      base_price_minor, discount_minor, final_price_minor, down_payment_minor, installment_months,
      deal_date, signed_at, created_at, updated_at
    ) VALUES (
      ${`G09-C-${runId}`}, ${cLead.id}, ${cUnit.id}, ${repUser.id}, 'SIGNED', 'INSTALLMENT', 'TJS',
      50000000, 0, 50000000, 10000000, 2, ${nowIso.slice(0, 10)}, ${nowIso}, ${nowIso}, ${nowIso}
    )
    RETURNING id, contract_number
  `;
  tracker.dealIds.push(Number(cDeal.id));

  const [cSched] = await sql`
    INSERT INTO public.deal_payment_schedules (deal_id, payment_number, due_date, amount_minor, paid_amount_minor, status, created_at, updated_at)
    VALUES (${cDeal.id}, 1, ${new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)}, 20000000, 0, 'UPCOMING', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const vgUuid = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2';
  const contractDeskId = tracker.projectIds[0] === 4
    ? (tracker.dictionaryIds.find((id) => id === vgUuid) || tracker.dictionaryIds[0])
    : tracker.dictionaryIds[0];
  const [cPay] = await sql`
    INSERT INTO public.payments (
      deal_id, schedule_id, amount_minor, currency, payment_date, method, status,
      created_by_user_id, cash_desk_id, operation_type, settlement_method, reference, created_at
    ) VALUES (
      ${cDeal.id}, ${cSched.id}, 10000000, 'TJS', ${nowIso.slice(0, 10)}, 'CASH', 'ACTIVE',
      ${adminUser.id}, ${contractDeskId}, 'INCOME', 'CASH', ${`CREF-${runId}`}, ${nowIso}
    )
    RETURNING id
  `;

  // 6. Outbox + atomic effect without duplicates
  const claimed = await sql`
    SELECT * FROM public.fn_claim_outbox_batch('worker_4f1', 10, 60, true)
  `;
  let appliedEffects = 0;
  for (const ev of claimed) {
    const targetLeadId = Number(ev.aggregate_id);
    const [leadRow] = await sql`SELECT responsible_user_id FROM public.leads WHERE id = ${targetLeadId}`;
    const taskPayload = [{
      assigned_user_id: leadRow?.responsible_user_id || repUser.id,
      created_by: adminUser.id,
      rule_key: 'rule_4f1',
      event_ref: `ev_${ev.id}`,
      type: 'CALL',
      priority: 'NORMAL',
      title: `GAP09_${runId}_OutboxTask_${ev.id}`,
      due_date: dueAt.toISOString().slice(0, 10)
    }];
    const [eff] = await sql`
      SELECT public.fn_apply_outbox_effect(
        ${ev.id}::bigint,
        ${ev.lease_token}::text,
        ${targetLeadId}::bigint,
        ${leadRow?.responsible_user_id || null}::bigint,
        false,
        ${sql.json(taskPayload)},
        '[]'::jsonb,
        '[]'::jsonb
      ) AS res
    `;
    if (eff.res?.ok === true) appliedEffects += 1;
    await sql`SELECT public.fn_complete_outbox_event(${ev.id}::bigint, ${ev.lease_token}::text, 'DONE'::text, NULL::text, NULL::text)`;
  }

  const [{ c: outboxDupKeys }] = await sql`
    SELECT COUNT(*)::int AS c FROM (
      SELECT idempotency_key FROM public.crm_event_outbox
      WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${tracker.leadIds.map(String)})
      GROUP BY idempotency_key HAVING COUNT(*) > 1
    ) t
  `;
  const [{ c: taskDupEffects }] = await sql`
    SELECT COUNT(*)::int AS c FROM (
      SELECT lead_id, rule_key, event_ref FROM public.tasks
      WHERE lead_id = ANY(${tracker.leadIds}) AND event_ref IS NOT NULL
      GROUP BY lead_id, rule_key, event_ref HAVING COUNT(*) > 1
    ) t
  `;

  // 7. PostgREST + PostgreSQL RPC privilege checks:
  //    - Call each RPC with valid synthetic payload under service_role (must succeed 200)
  //    - Call the exact same route & payload under anon and authenticated (record status + PostgREST code)
  //    - Verify has_function_privilege('PUBLIC'|'anon'|'authenticated') = false on exact signatures
  //    - Verify SET LOCAL ROLE anon / authenticated execution fails with 42501 in a rolled-back PG tx
  const pgrstCall = async (pathStr, token, method = 'GET', body = null) => {
    const res = await fetch(`${pgrstUrl}${pathStr}`, {
      method,
      headers: {
        apikey: token,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* ignore */ }
    return {
      status: res.status,
      ok: res.ok,
      code: parsed?.code || null,
      message: parsed?.message || null
    };
  };

  const rpcSpecs = [
    {
      name: 'fn_outbox_diagnostics',
      signature: 'public.fn_outbox_diagnostics()',
      path: '/rest/v1/rpc/fn_outbox_diagnostics',
      payload: {},
      pgTestSql: 'SELECT public.fn_outbox_diagnostics()'
    },
    {
      name: 'fn_assign_lead_atomic',
      signature: 'public.fn_assign_lead_atomic(bigint, bigint, bigint, text, integer, boolean, integer)',
      path: '/rest/v1/rpc/fn_assign_lead_atomic',
      payload: {
        p_lead_id: Number(cLead.id),
        p_target_user_id: Number(repUser.id),
        p_actor_user_id: Number(adminUser.id),
        p_reason: 'R09.4F.2 RPC verification',
        p_max_capacity: 150,
        p_is_manual: true,
        p_expected_version: Number(stageOk.res.version)
      },
      pgTestSql: `SELECT public.fn_assign_lead_atomic(${Number(cLead.id)}::bigint, ${Number(repUser.id)}::bigint, ${Number(adminUser.id)}::bigint, 'R09.4F.2 PG check'::text, 150, true, ${Number(stageOk.res.version)}::int)`
    },
    {
      name: 'fn_update_lead_stage_atomic',
      signature: 'public.fn_update_lead_stage_atomic(bigint, character varying, character varying, text, bigint, integer, character varying, timestamp with time zone, bigint, timestamp with time zone, text)',
      path: '/rest/v1/rpc/fn_update_lead_stage_atomic',
      payload: {
        p_lead_id: Number(cLead.id),
        p_target_stage: 'NEGOTIATION',
        p_lost_reason: null,
        p_comment: 'R09.4F.2 RPC verification',
        p_actor_user_id: Number(repUser.id),
        p_expected_version: null
      },
      pgTestSql: `SELECT public.fn_update_lead_stage_atomic(${Number(cLead.id)}::bigint, 'NEGOTIATION'::varchar, NULL::varchar, 'R09.4F.2 PG check'::text, ${Number(repUser.id)}::bigint, NULL::int)`
    },
    {
      name: 'fn_claim_outbox_batch',
      signature: 'public.fn_claim_outbox_batch(text, integer, integer, boolean)',
      path: '/rest/v1/rpc/fn_claim_outbox_batch',
      payload: {
        p_worker_id: `rpc_chk_${runId}`,
        p_batch_size: 1,
        p_lease_seconds: 10,
        p_ignore_enabled: true
      },
      pgTestSql: `SELECT * FROM public.fn_claim_outbox_batch('rpc_chk_${runId}'::text, 1, 10, true)`
    }
  ];

  const rpcMatrix = {};
  for (const spec of rpcSpecs) {
    const serviceRoleRes = await pgrstCall(spec.path, serviceKey, 'POST', spec.payload);
    const anonRes = await pgrstCall(spec.path, anonKey, 'POST', spec.payload);
    const authRes = await pgrstCall(spec.path, authKey, 'POST', spec.payload);

    const [privRow] = await sql`
      SELECT
        has_function_privilege('public', ${spec.signature}, 'EXECUTE') AS public_exec,
        has_function_privilege('anon', ${spec.signature}, 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', ${spec.signature}, 'EXECUTE') AS auth_exec
    `;

    const tryRoleExec = async (roleName) => {
      try {
        await sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${roleName}`);
          await tx.unsafe(spec.pgTestSql);
          throw new Error('UNEXPECTED_EXEC_SUCCESS');
        });
        return { denied: false, pgCode: null };
      } catch (err) {
        return {
          denied: err?.code === '42501',
          pgCode: err?.code || null,
          message: err?.message || String(err)
        };
      }
    };

    const pgAnonExec = await tryRoleExec('anon');
    const pgAuthExec = await tryRoleExec('authenticated');

    rpcMatrix[spec.name] = {
      signature: spec.signature,
      path: spec.path,
      service_role: { status: serviceRoleRes.status, ok: serviceRoleRes.ok, code: serviceRoleRes.code },
      anon: { status: anonRes.status, ok: anonRes.ok, code: anonRes.code, message: anonRes.message },
      authenticated: { status: authRes.status, ok: authRes.ok, code: authRes.code, message: authRes.message },
      pgPrivileges: privRow,
      pgRoleExecCheck: {
        anon: pgAnonExec,
        authenticated: pgAuthExec
      }
    };
  }

  const pgrstChecks = {
    serviceRoleDiagRpc: rpcMatrix.fn_outbox_diagnostics.service_role,
    anonTableDenied: {
      crm_event_outbox: await pgrstCall('/rest/v1/crm_event_outbox?select=id&limit=1', anonKey),
      user_project_access: await pgrstCall('/rest/v1/user_project_access?select=id&limit=1', anonKey),
      tasks: await pgrstCall('/rest/v1/tasks?select=id&limit=1', anonKey)
    },
    authTableDenied: {
      crm_event_outbox: await pgrstCall('/rest/v1/crm_event_outbox?select=id&limit=1', authKey),
      user_project_access: await pgrstCall('/rest/v1/user_project_access?select=id&limit=1', authKey),
      tasks: await pgrstCall('/rest/v1/tasks?select=id&limit=1', authKey)
    },
    anonRpcDenied: {
      fn_assign_lead_atomic: rpcMatrix.fn_assign_lead_atomic.anon,
      fn_update_lead_stage_atomic: rpcMatrix.fn_update_lead_stage_atomic.anon,
      fn_claim_outbox_batch: rpcMatrix.fn_claim_outbox_batch.anon,
      fn_outbox_diagnostics: rpcMatrix.fn_outbox_diagnostics.anon
    },
    authRpcDenied: {
      fn_assign_lead_atomic: rpcMatrix.fn_assign_lead_atomic.authenticated,
      fn_update_lead_stage_atomic: rpcMatrix.fn_update_lead_stage_atomic.authenticated,
      fn_claim_outbox_batch: rpcMatrix.fn_claim_outbox_batch.authenticated,
      fn_outbox_diagnostics: rpcMatrix.fn_outbox_diagnostics.authenticated
    },
    rpcMatrix
  };

  // 8. Cleanup & verify zero leftover synthetic rows
  const cleanupErrors = await cleanupSyntheticDataset(sql, runId, tracker);
  const [leftovers] = await sql`
    SELECT
      (SELECT COUNT(*)::int FROM public.leads WHERE full_name LIKE ${`GAP09_${runId}%`}) AS leads,
      (SELECT COUNT(*)::int FROM public.users WHERE email LIKE ${`gap09_${runId}%`}) AS users,
      (SELECT COUNT(*)::int FROM public.projects WHERE name LIKE ${`GAP09_LOAD_${runId}%`}) AS projects,
      (SELECT COUNT(*)::int FROM public.tasks WHERE title LIKE ${`GAP09_${runId}%`}) AS tasks,
      (SELECT COUNT(*)::int FROM public.deals WHERE contract_number LIKE ${`G09-%${runId}%`}) AS deals,
      (SELECT COUNT(*)::int FROM public.user_notifications WHERE dedupe_key LIKE ${`gap09-notif-${runId}%`}) AS user_notifications
  `;

  const allDeniedOk = [
    ...Object.values(pgrstChecks.anonTableDenied),
    ...Object.values(pgrstChecks.authTableDenied),
    ...Object.values(pgrstChecks.anonRpcDenied),
    ...Object.values(pgrstChecks.authRpcDenied)
  ].every((r) => r.status === 401 || r.status === 403 || r.status === 404);

  const allRpcMatrixOk = Object.values(pgrstChecks.rpcMatrix).every((entry) => (
    entry.service_role.status === 200
    && entry.service_role.ok === true
    && (entry.anon.status === 401 || entry.anon.status === 403 || entry.anon.status === 404)
    && (entry.authenticated.status === 401 || entry.authenticated.status === 403 || entry.authenticated.status === 404)
    && entry.pgPrivileges?.public_exec === false
    && entry.pgPrivileges?.anon_exec === false
    && entry.pgPrivileges?.auth_exec === false
    && entry.pgRoleExecCheck?.anon?.denied === true
    && entry.pgRoleExecCheck?.authenticated?.denied === true
  ));

  const allLeftoversZero = Object.values(leftovers).every((v) => v === 0);

  const result = {
    status: (
      pkoMeta?.rls_enabled === true
      && pkoMeta?.force_rls === false
      && pkoMeta?.owner === 'postgres'
      && Number(pkoRow?.last_number) >= 94
      && seededCounts.projects >= 4
      && seededCounts.users >= 20
      && seededCounts.sales_plans >= 6
      && seededCounts.leads >= 200
      && seededCounts.tasks >= 124
      && seededCounts.deals >= 216
      && seededCounts.lead_assignment_history >= 4
      && seededCounts.user_notifications >= 2408
      && assignOk.res?.success === true
      && stageOk.res?.success === true
      && versionConflict.res?.success === false
      && Number(cTask.id) > 0
      && Number(cDeal.id) > 0
      && Number(cSched.id) > 0
      && Number(cPay.id) > 0
      && claimed.length > 0
      && appliedEffects > 0
      && outboxDupKeys === 0
      && taskDupEffects === 0
      && pgrstChecks.serviceRoleDiagRpc.status === 200
      && allDeniedOk
      && allRpcMatrixOk
      && cleanupErrors.length === 0
      && allLeftoversZero
    ) ? 'PASS' : 'FAIL',
    runId,
    pkoCounter: {
      meta: pkoMeta,
      columns: pkoCols,
      privileges: pkoPrivs,
      initialRow: pkoRow
    },
    seededCounts2x: seededCounts,
    contractChecks: {
      leadId: Number(cLead.id),
      assignSuccess: assignOk.res?.success === true,
      stageSuccess: stageOk.res?.success === true,
      versionConflictCaught: versionConflict.res?.success === false,
      versionConflictDetail: versionConflict.res,
      taskId: Number(cTask.id),
      dealId: Number(cDeal.id),
      scheduleId: Number(cSched.id),
      paymentId: Number(cPay.id),
      outboxClaimed: claimed.length,
      outboxEffectsApplied: appliedEffects,
      outboxDupKeys,
      taskDupEffects
    },
    postgrestChecks: pgrstChecks,
    cleanup: {
      cleanupErrors,
      leftovers
    }
  };

  if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
}
