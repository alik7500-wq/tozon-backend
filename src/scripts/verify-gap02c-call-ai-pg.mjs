/**
 * Reproducible 2-process PostgreSQL + PostgREST acceptance script for GAP-02C (F-20).
 *
 * Scenarios:
 *   1. Two independent worker processes racing fn_claim_call_ai_batch (SKIP LOCKED)
 *   2. Long processing with live fn_renew_call_ai_lease blocking second worker claim
 *   3. Lease loss: stale worker cannot save READY
 *   4. Recovery of already-saved intermediate result (ai_completed_at) without re-calling AI
 *   5. Last-attempt lease expiry -> FAILED (LEASE_EXPIRED_MAX_ATTEMPTS), no eternal PROCESSING
 *   6. Parallel fn_confirm_call_ai_task via 2 processes with IPC barrier -> exactly 1 linked task
 *   7. Concurrent confirmation vs project access revocation / user deactivation
 *   8. Forced SQL trigger failure on UPDATE call_ai_analyses after INSERT tasks -> full rollback
 *   9. PostgREST RPC checks: positive service_role + negative anon & authenticated (404 != denial)
 *
 * Requires an isolated disposable test PostgreSQL DB via TEST_DATABASE_URL.
 * Never run against production. Exits with code 2 (NOT_RUN) when TEST_DATABASE_URL is missing.
 */
import postgres from 'postgres';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  console.log(JSON.stringify({
    status: 'NOT_RUN',
    reason: 'TEST_DATABASE_URL is not set (requires isolated disposable test PostgreSQL)'
  }));
  process.exit(2);
}

const CHILD_TIMEOUT_MS = 15000;
const sql = postgres(dbUrl, {
  max: 4,
  connection: { statement_timeout: 15000, lock_timeout: 8000 }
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
      if (msg?.type === 'READY') resolve();
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      reject(new Error(`Child ${mode} exited early (${code}): ${err || out}`));
    });
  });

  const donePromise = new Promise((resolve, reject) => {
    child.once('exit', (code) => {
      clearTimeout(timeoutHandle);
      activeChildren.delete(child);
      if (code !== 0) {
        return reject(new Error(`Child ${mode} failed (${code}): ${err || out}`));
      }
      try {
        const lastLine = out.trim().split('\n').pop();
        resolve(JSON.parse(lastLine));
      } catch (e) {
        reject(new Error(`Invalid JSON from child ${mode}: ${out} (${e.message})`));
      }
    });
  });

  return {
    readyPromise,
    go: () => child.send({ type: 'GO' }),
    donePromise
  };
}

async function runParent() {
  const runTag = `gap02c_${Date.now()}_${process.pid}`;
  const created = {
    projectId: null,
    userIds: [],
    leadIds: [],
    analysisIds: [],
    origSettingsEnabled: null,
    triggerCreated: false
  };

  const results = {};

  try {
    const versionRows = await sql`SELECT version() AS v`;
    console.log('[verify-gap02c-call-ai-pg] PostgreSQL:', versionRows[0]?.v);

    const [origSettings] = await sql`SELECT is_enabled FROM public.call_ai_settings WHERE id = 1`;
    assert.ok(origSettings !== undefined, 'call_ai_settings row id=1 must exist (migration 080)');
    created.origSettingsEnabled = origSettings.is_enabled;
    await sql`UPDATE public.call_ai_settings SET is_enabled = TRUE WHERE id = 1`;

    // Create isolated synthetic project, users, project access, and leads
    const [proj] = await sql`
      INSERT INTO public.projects (name) VALUES (${`Proj_${runTag}`}) RETURNING id
    `;
    created.projectId = proj.id;

    const [adminUser] = await sql`
      INSERT INTO public.users (name, role, is_active, is_sales_rep, all_projects_access)
      VALUES (${`Admin_${runTag}`}, 'ADMIN', 1, FALSE, TRUE) RETURNING id
    `;
    const [mgrUser] = await sql`
      INSERT INTO public.users (name, role, is_active, is_sales_rep, all_projects_access)
      VALUES (${`Mgr_${runTag}`}, 'SALES_MANAGER', 1, TRUE, FALSE) RETURNING id
    `;
    created.userIds.push(adminUser.id, mgrUser.id);

    await sql`
      INSERT INTO public.user_project_access (user_id, project_id, can_view)
      VALUES (${mgrUser.id}, ${proj.id}, TRUE)
    `;

    const [lead] = await sql`
      INSERT INTO public.leads (full_name, phone, status, stage, responsible_user_id, interested_project_id)
      VALUES (${`Lead_${runTag}`}, '+992900009988', 'NEW', 'NEW', ${mgrUser.id}, ${proj.id})
      RETURNING id
    `;
    created.leadIds.push(lead.id);

    // Scenario 1: Two processes racing fn_claim_call_ai_batch (SKIP LOCKED)
    const [a1] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c1`}, 'QUEUED', ${`${runTag}_k1`}) RETURNING id
    `;
    created.analysisIds.push(a1.id);

    const w1 = spawnSyncedChild('claim', { workerId: `${runTag}_w1`, leaseSeconds: 60 });
    const w2 = spawnSyncedChild('claim', { workerId: `${runTag}_w2`, leaseSeconds: 60 });
    await Promise.all([w1.readyPromise, w2.readyPromise]);
    w1.go();
    w2.go();
    const [r1, r2] = await Promise.all([w1.donePromise, w2.donePromise]);
    const claimedList = [...r1.claimedIds, ...r2.claimedIds].filter((id) => Number(id) === Number(a1.id));
    assert.equal(claimedList.length, 1, 'Scenario 1: exactly one worker claims the job');
    results.concurrent_claim = 'PASS';

    // Scenario 2: Live fn_renew_call_ai_lease blocks second worker claim
    const [rowA1] = await sql`SELECT lease_token FROM public.call_ai_analyses WHERE id = ${a1.id}`;
    const [renewRes] = await sql`SELECT public.fn_renew_call_ai_lease(${a1.id}, ${rowA1.lease_token}, 60) AS res`;
    assert.equal(renewRes.res.ok, true, 'Scenario 2: owner lease renewal succeeds');
    const secondClaim = await sql`SELECT id FROM public.fn_claim_call_ai_batch(${`${runTag}_w3`}, 5, 60, true)`;
    assert.equal(secondClaim.some((r) => Number(r.id) === Number(a1.id)), false, 'Scenario 2: renewed job cannot be claimed by second worker');
    results.lease_renewal = 'PASS';

    // Scenario 3: Stale worker cannot save READY after lease loss
    await sql`UPDATE public.call_ai_analyses SET lease_token = 'other_owner_token' WHERE id = ${a1.id}`;
    const [staleRes] = await sql`
      SELECT public.fn_complete_call_ai_analysis(${a1.id}, ${rowA1.lease_token}, 'READY', '{"summary":"stale"}'::jsonb) AS res
    `;
    assert.equal(staleRes.res.code, 'LEASE_LOST', 'Scenario 3: stale owner gets LEASE_LOST');
    results.lease_loss_guard = 'PASS';

    // Scenario 4: Recovery of already-saved intermediate result on exhausted expired PROCESSING
    const [aRec] = await sql`
      INSERT INTO public.call_ai_analyses (
        lead_id, project_id, external_call_id, status, attempt_count, max_attempts,
        lease_token, lease_expires_at, ai_completed_at, result_payload_json, idempotency_key
      )
      VALUES (
        ${lead.id}, ${proj.id}, ${`${runTag}_c_rec`}, 'PROCESSING', 3, 3,
        'exp_rec', NOW() - interval '2 minutes', NOW(), '{"summary":"saved"}'::jsonb, ${`${runTag}_k_rec`}
      )
      RETURNING id
    `;
    created.analysisIds.push(aRec.id);
    const recClaim = await sql`SELECT id, max_attempts FROM public.fn_claim_call_ai_batch(${`${runTag}_w_rec`}, 5, 60, true)`;
    const recRow = recClaim.find((r) => Number(r.id) === Number(aRec.id));
    assert.ok(recRow && Number(recRow.max_attempts) === 4, 'Scenario 4: saved intermediate result recovered for completion');
    results.intermediate_recovery = 'PASS';

    // Scenario 5: Last-attempt lease expiry (without saved result) transitions to FAILED
    const [aExp] = await sql`
      INSERT INTO public.call_ai_analyses (
        lead_id, project_id, external_call_id, status, attempt_count, max_attempts,
        lease_token, lease_expires_at, idempotency_key
      )
      VALUES (
        ${lead.id}, ${proj.id}, ${`${runTag}_c_exp`}, 'PROCESSING', 3, 3,
        'exp_fail', NOW() - interval '2 minutes', ${`${runTag}_k_exp`}
      )
      RETURNING id
    `;
    created.analysisIds.push(aExp.id);
    await sql`SELECT id FROM public.fn_claim_call_ai_batch(${`${runTag}_w_sweep`}, 1, 60, true)`;
    const [expCheck] = await sql`SELECT status, error_code FROM public.call_ai_analyses WHERE id = ${aExp.id}`;
    assert.equal(expCheck.status, 'FAILED');
    assert.equal(expCheck.error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS');
    results.last_attempt_expiry = 'PASS';

    // Scenario 6: Parallel fn_confirm_call_ai_task via 2 processes -> exactly 1 task
    const [aConf] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_conf`}, 'READY', 'Ready summary', ${`${runTag}_k_conf`}) RETURNING id
    `;
    created.analysisIds.push(aConf.id);

    const p1 = spawnSyncedChild('confirm', { analysisId: aConf.id, actorId: mgrUser.id });
    const p2 = spawnSyncedChild('confirm', { analysisId: aConf.id, actorId: mgrUser.id });
    await Promise.all([p1.readyPromise, p2.readyPromise]);
    p1.go();
    p2.go();
    const [cp1, cp2] = await Promise.all([p1.donePromise, p2.donePromise]);
    assert.equal(cp1.res.ok, true);
    assert.equal(cp2.res.ok, true);
    assert.equal(cp1.res.task.id, cp2.res.task.id, 'Scenario 6: both processes return the exact same task');
    const taskCountRows = await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lead.id}`;
    assert.equal(taskCountRows[0].c, 1);
    results.parallel_confirm = 'PASS';

    // Scenario 7: Concurrent confirmation vs project access revocation / user deactivation
    const [aRace] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_race`}, 'READY', 'Race summary', ${`${runTag}_k_race`}) RETURNING id
    `;
    created.analysisIds.push(aRace.id);

    const rc1 = spawnSyncedChild('confirm', { analysisId: aRace.id, actorId: mgrUser.id });
    const rc2 = spawnSyncedChild('revoke', { userId: mgrUser.id, actorId: adminUser.id });
    await Promise.all([rc1.readyPromise, rc2.readyPromise]);
    rc1.go();
    rc2.go();
    const [rr1, rr2] = await Promise.all([rc1.donePromise, rc2.donePromise]);
    assert.equal(rr2.ok, true);
    if (rr1.res.ok === true) {
      assert.ok(rr1.res.task?.id, 'Scenario 7: committed before revocation created valid task');
    } else {
      assert.equal(rr1.res.status, 403, 'Scenario 7: committed after revocation returned 403');
    }
    results.confirm_vs_revoke_race = 'PASS';

    // Scenario 8: Forced SQL trigger failure after INSERT tasks -> full rollback
    const [aTrig] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_trig`}, 'READY', 'Trigger summary', ${`${runTag}_k_trig`}) RETURNING id
    `;
    created.analysisIds.push(aTrig.id);
    await sql`UPDATE public.user_project_access SET can_view = TRUE WHERE user_id = ${mgrUser.id} AND project_id = ${proj.id}`;

    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION public.fn_${runTag}_fail_update()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.confirmed_task_id IS NOT NULL THEN
          RAISE EXCEPTION 'FORCED_TRIGGER_ROLLBACK';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_${runTag}_fail_update
      BEFORE UPDATE ON public.call_ai_analyses
      FOR EACH ROW EXECUTE FUNCTION public.fn_${runTag}_fail_update();
    `);
    created.triggerCreated = true;

    const tasksBeforeTrig = (await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lead.id}`)[0].c;
    let trigThrew = false;
    try {
      await sql`
        SELECT public.fn_confirm_call_ai_task(
          ${aTrig.id}, ${mgrUser.id}, 'SALES_MANAGER', false,
          'CALL', 'Trigger Rollback Task', '2026-12-01T10:00:00Z'::timestamptz, '2026-12-01', false, 'Asia/Dushanbe'
        )
      `;
    } catch (e) {
      trigThrew = String(e.message).includes('FORCED_TRIGGER_ROLLBACK');
    }
    assert.equal(trigThrew, true, 'Scenario 8: trigger exception must be thrown');
    const tasksAfterTrig = (await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lead.id}`)[0].c;
    assert.equal(tasksAfterTrig, tasksBeforeTrig, 'Scenario 8: INSERT tasks rolled back completely');
    const [aTrigAfter] = await sql`SELECT confirmed_task_id FROM public.call_ai_analyses WHERE id = ${aTrig.id}`;
    assert.equal(aTrigAfter.confirmed_task_id, null);
    results.trigger_rollback = 'PASS';

    // Scenario 9: PostgREST RPC verification (service_role positive + anon/authenticated negative; 404 is NOT proof!)
    const postgrestUrl = process.env.TEST_POSTGREST_URL;
    const serviceKey = process.env.TEST_SERVICE_ROLE_KEY;
    const anonKey = process.env.TEST_ANON_KEY;
    const authJwt = process.env.TEST_AUTHENTICATED_JWT;

    const postgrest = {
      service_role: 'NOT_RUN',
      anon: 'NOT_RUN',
      authenticated: 'NOT_RUN'
    };

    if (postgrestUrl && serviceKey) {
      const srResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          p_analysis_id: aConf.id,
          p_actor_user_id: mgrUser.id,
          p_task_type: 'CALL',
          p_title: 'PostgREST SR Check',
          p_due_at: '2026-12-01T10:00:00Z',
          p_due_date: '2026-12-01'
        })
      });
      assert.equal(srResp.status, 200, `Expected service_role RPC 200, got ${srResp.status}`);
      const srBody = await srResp.json();
      assert.equal(srBody.ok, true);
      postgrest.service_role = 'PASS';
    }

    if (postgrestUrl && anonKey) {
      const anonResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ p_analysis_id: aConf.id, p_actor_user_id: mgrUser.id })
      });
      assert.ok(anonResp.status === 401 || anonResp.status === 403, `Expected anon 401/403 (404 is NOT accepted), got ${anonResp.status}`);
      postgrest.anon = 'PASS';
    }

    if (postgrestUrl && authJwt) {
      const authResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: {
          apikey: anonKey || authJwt,
          Authorization: `Bearer ${authJwt}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ p_analysis_id: aConf.id, p_actor_user_id: mgrUser.id })
      });
      assert.ok(authResp.status === 401 || authResp.status === 403, `Expected authenticated 401/403 (404 is NOT accepted), got ${authResp.status}`);
      postgrest.authenticated = 'PASS';
    }

    const allPostgrestPassed = Object.values(postgrest).every((v) => v === 'PASS');
    const overallStatus = allPostgrestPassed ? 'PASS' : 'PARTIAL';
    console.log(JSON.stringify({ status: overallStatus, scenarios: results, postgrest }));
    if (!allPostgrestPassed) {
      process.exitCode = 2; // Incomplete environment is NOT treated as green CI PASS
    }
  } finally {
    killAllActiveChildren();
    if (created.triggerCreated) {
      await sql.unsafe(`
        DROP TRIGGER IF EXISTS trg_${runTag}_fail_update ON public.call_ai_analyses;
        DROP FUNCTION IF EXISTS public.fn_${runTag}_fail_update();
      `).catch(() => {});
    }
    if (created.leadIds.length > 0) {
      await sql`DELETE FROM public.tasks WHERE lead_id = ANY(${created.leadIds})`.catch(() => {});
    }
    if (created.analysisIds.length > 0) {
      await sql`DELETE FROM public.call_ai_analyses WHERE id = ANY(${created.analysisIds})`.catch(() => {});
    }
    if (created.leadIds.length > 0) {
      await sql`DELETE FROM public.leads WHERE id = ANY(${created.leadIds})`.catch(() => {});
    }
    if (created.userIds.length > 0) {
      await sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${created.userIds})`.catch(() => {});
      await sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`.catch(() => {});
    }
    if (created.projectId) {
      await sql`DELETE FROM public.projects WHERE id = ${created.projectId}`.catch(() => {});
    }
    if (created.origSettingsEnabled !== null) {
      await sql`UPDATE public.call_ai_settings SET is_enabled = ${created.origSettingsEnabled} WHERE id = 1`.catch(() => {});
    }
    await sql.end({ timeout: 2 });
  }
}

async function runChild(mode, payloadJson) {
  const payload = JSON.parse(payloadJson);
  process.send({ type: 'READY' });
  await new Promise((resolve) => process.once('message', (m) => { if (m?.type === 'GO') resolve(); }));

  if (mode === 'claim') {
    const rows = await sql`SELECT id FROM public.fn_claim_call_ai_batch(${payload.workerId}, 1, ${payload.leaseSeconds}, true)`;
    console.log(JSON.stringify({ claimedIds: rows.map((r) => r.id) }));
  } else if (mode === 'confirm') {
    const [row] = await sql`
      SELECT public.fn_confirm_call_ai_task(
        ${payload.analysisId}, ${payload.actorId}, 'SALES_MANAGER', false,
        'CALL', 'Parallel Confirm', '2026-12-01T10:00:00Z'::timestamptz, '2026-12-01', false, 'Asia/Dushanbe'
      ) AS res
    `;
    console.log(JSON.stringify({ res: row.res }));
  } else if (mode === 'revoke') {
    await sql`SELECT public.fn_set_user_project_access(${payload.userId}, false, ARRAY[]::bigint[], ${payload.actorId})`;
    console.log(JSON.stringify({ ok: true }));
  }
}

(async () => {
  try {
    if (process.argv[2] === '--child') {
      await runChild(process.argv[3], process.argv[4]);
    } else {
      await runParent();
    }
  } catch (err) {
    console.error('[verify-gap02c-call-ai-pg] ERROR:', err.message);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
})();
