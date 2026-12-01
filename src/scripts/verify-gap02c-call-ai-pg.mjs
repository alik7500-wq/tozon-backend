/**
 * Reproducible 2-process PostgreSQL + PostgREST acceptance script for GAP-02C (F-20).
 *
 * Scenarios:
 *   1. Two independent worker processes racing fn_claim_call_ai_batch (SKIP LOCKED)
 *   2. Long processing exceeding initial lease with live fn_renew_call_ai_lease blocking second worker
 *   3. Lease loss: stale worker cannot save READY
 *   4. Recovery of valid full result_payload_json through CallAiWorkerService with 0 AI provider calls
 *   5. Last-attempt lease expiry -> FAILED (LEASE_EXPIRED_MAX_ATTEMPTS), no eternal PROCESSING
 *   6. Parallel fn_confirm_call_ai_task via 2 processes with IPC barrier -> exactly 1 linked task
 *   7. Controlled lock-order races: (7a) project access revocation + fn_set_user_project_access restore, (7b) user deactivation
 *   8. Forced SQL trigger failure on UPDATE call_ai_analyses proving INSERT tasks executed & rolled back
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

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
process.env.SUPABASE_KEY = process.env.SUPABASE_KEY || 'pg-acceptance-dummy-key';
const { CallAiWorkerService } = await import('../modules/calls/callAiWorker.service.js');

const CHILD_TIMEOUT_MS = 15000;
const sql = postgres(dbUrl, {
  max: 6,
  connection: { statement_timeout: 15000, lock_timeout: 8000 }
});

const activeChildren = new Set();

function killAllActiveChildren() {
  for (const child of activeChildren) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  activeChildren.clear();
}

function createPgAdapter(pgSql) {
  return {
    async rpc(fnName, params) {
      if (fnName === 'fn_renew_call_ai_lease') {
        const [r] = await pgSql`SELECT public.fn_renew_call_ai_lease(${params.p_analysis_id}, ${params.p_lease_token}, ${params.p_lease_seconds}) AS res`;
        return { data: r.res, error: null };
      }
      if (fnName === 'fn_save_call_ai_intermediate') {
        const [r] = await pgSql`
          SELECT public.fn_save_call_ai_intermediate(
            ${params.p_analysis_id}, ${params.p_lease_token}, ${params.p_model_name},
            ${params.p_provider_request_id}, ${pgSql.json(params.p_audio_meta || null)},
            ${pgSql.json(params.p_result_payload)}
          ) AS res
        `;
        return { data: r.res, error: null };
      }
      if (fnName === 'fn_complete_call_ai_analysis') {
        const [r] = await pgSql`
          SELECT public.fn_complete_call_ai_analysis(
            ${params.p_analysis_id}, ${params.p_lease_token}, ${params.p_outcome}, ${pgSql.json(params.p_data || {})}
          ) AS res
        `;
        return { data: r.res, error: null };
      }
      return { data: null, error: null };
    }
  };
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
    const onMsg = (msg) => {
      if (msg?.type === 'READY') {
        child.off('message', onMsg);
        resolve();
      }
    };
    child.on('message', onMsg);
    child.once('error', reject);
    child.once('exit', (code) => {
      reject(new Error(`Child ${mode} exited early (${code}): ${err || out}`));
    });
  });

  const waitMessage = (expectedType) => new Promise((resolve, reject) => {
    const onMsg = (msg) => {
      if (msg?.type === expectedType) {
        child.off('message', onMsg);
        resolve(msg);
      }
    };
    child.on('message', onMsg);
    child.once('exit', (code) => reject(new Error(`Child ${mode} exited while waiting for ${expectedType} (${code}): ${err || out}`)));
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
    waitMessage,
    send: (msg) => child.send(msg),
    go: () => child.send({ type: 'GO' }),
    donePromise
  };
}

const VALID_FULL_PAYLOAD = {
  modelName: 'whisper-1+gpt-4o-mini',
  providerRequestId: 'req_pg_rec',
  transcriptText: 'Интересует квартира.',
  transcriptSegments: [{ ref_id: 'seg_1', start_sec: 0, end_sec: 5, text: 'Интересует квартира.' }],
  structured: {
    summary: 'Восстановленное резюме',
    needs: [{ text: 'Квартира', fragment_ref: 'seg_1' }],
    agreements: [],
    objections: [],
    suggested_next_step: { title: 'Перезвонить', type: 'CALL', due_hint: null, rationale: 'План', fragment_ref: 'seg_1' },
    checklist: [{ item: 'Приветствие', status: 'DONE', fragment_ref: 'seg_1' }],
    fragments: [{ ref_id: 'seg_1', start_sec: 0, end_sec: 5, quote: 'Интересует квартира.', confidence_note: null }],
    uncertainties: [],
    limitations: { speaker_diarization_available: false, language_notes: 'Тестовый провайдер' }
  },
  audioMeta: { content_type: 'audio/mpeg', byte_length: 128, duration_seconds: 5 }
};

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
  const cleanupErrors = [];
  const results = {};

  try {
    const versionRows = await sql`SELECT version() AS v`;
    console.log('[verify-gap02c-call-ai-pg] PostgreSQL:', versionRows[0]?.v);

    const [origSettings] = await sql`SELECT is_enabled FROM public.call_ai_settings WHERE id = 1`;
    assert.ok(origSettings !== undefined, 'call_ai_settings row id=1 must exist (migration 080)');
    created.origSettingsEnabled = origSettings.is_enabled;
    await sql`UPDATE public.call_ai_settings SET is_enabled = TRUE WHERE id = 1`;

    const [proj] = await sql`INSERT INTO public.projects (name) VALUES (${`Proj_${runTag}`}) RETURNING id`;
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

    await sql`SELECT public.fn_set_user_project_access(${mgrUser.id}, false, ARRAY[${proj.id}]::bigint[], ${adminUser.id})`;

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

    // Scenario 2: Heartbeat exceeding initial lease + second worker attempt during processing
    const [a2] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c2`}, 'QUEUED', ${`${runTag}_k2`}) RETURNING id
    `;
    created.analysisIds.push(a2.id);
    const [claimedA2] = await sql`SELECT * FROM public.fn_claim_call_ai_batch(${`${runTag}_hb1`}, 1, 30, true)`;
    assert.equal(Number(claimedA2.id), Number(a2.id));
    // Shorten initial lease_expires_at to 180ms so processing (420ms) exceeds initial lease!
    await sql`UPDATE public.call_ai_analyses SET lease_expires_at = NOW() + interval '180 milliseconds' WHERE id = ${a2.id}`;

    let secondClaimIdsDuringHb = null;
    const hbRes = await CallAiWorkerService.processClaimedAnalysis(createPgAdapter(sql), claimedA2, {
      leaseSeconds: 30,
      renewIntervalMs: 45,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/hb.mp3', durationSeconds: 5 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: {
        async analyzeCallAudio() {
          await new Promise((r) => setTimeout(r, 240)); // past initial 180ms!
          const wHb2 = spawnSyncedChild('claim', { workerId: `${runTag}_hb2`, leaseSeconds: 30 });
          await wHb2.readyPromise;
          wHb2.go();
          const rHb2 = await wHb2.donePromise;
          secondClaimIdsDuringHb = rHb2.claimedIds;
          await new Promise((r) => setTimeout(r, 180));
          return VALID_FULL_PAYLOAD;
        }
      }
    });
    assert.equal(hbRes.outcome, 'READY');
    assert.equal(secondClaimIdsDuringHb.some((id) => Number(id) === Number(a2.id)), false, 'Scenario 2: second worker must NOT steal renewed job');
    results.lease_renewal_heartbeat = 'PASS';

    // Scenario 3: Lease loss -> stale worker cannot save READY
    await sql`UPDATE public.call_ai_analyses SET lease_token = 'other_owner_token', status = 'PROCESSING', lease_expires_at = NOW() + interval '1 minute' WHERE id = ${a1.id}`;
    const [staleRes] = await sql`
      SELECT public.fn_complete_call_ai_analysis(${a1.id}, ${r1.claimedIds.length ? 'stale_tok' : 'stale_tok'}, 'READY', '{"summary":"stale"}'::jsonb) AS res
    `;
    assert.equal(staleRes.res.code, 'LEASE_LOST');
    results.lease_loss_guard = 'PASS';

    // Scenario 4: Recovery of valid full result_payload_json through CallAiWorkerService with 0 AI calls
    const [aRec] = await sql`
      INSERT INTO public.call_ai_analyses (
        lead_id, project_id, external_call_id, status, attempt_count, max_attempts,
        lease_token, lease_expires_at, ai_completed_at, result_payload_json, idempotency_key
      )
      VALUES (
        ${lead.id}, ${proj.id}, ${`${runTag}_c_rec`}, 'PROCESSING', 3, 3,
        'exp_rec', NOW() - interval '2 minutes', NOW(), ${sql.json(VALID_FULL_PAYLOAD)}, ${`${runTag}_k_rec`}
      )
      RETURNING id
    `;
    created.analysisIds.push(aRec.id);
    const [recClaimed] = await sql`SELECT * FROM public.fn_claim_call_ai_batch(${`${runTag}_w_rec`}, 5, 60, true)`;
    assert.equal(Number(recClaimed.id), Number(aRec.id));
    let aiCallCount = 0;
    const recWorkerRes = await CallAiWorkerService.processClaimedAnalysis(createPgAdapter(sql), recClaimed, {
      aiProvider: { analyzeCallAudio: async () => { aiCallCount += 1; return VALID_FULL_PAYLOAD; } }
    });
    assert.equal(recWorkerRes.outcome, 'READY');
    assert.equal(aiCallCount, 0, 'Scenario 4: recovery must NOT re-call AI provider');
    const [recAfter] = await sql`SELECT status, summary FROM public.call_ai_analyses WHERE id = ${aRec.id}`;
    assert.equal(recAfter.status, 'READY');
    results.intermediate_recovery = 'PASS';

    // Scenario 5: Last-attempt lease expiry (without saved result) -> FAILED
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
    assert.equal(cp1.res.task.id, cp2.res.task.id);
    assert.equal((await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lead.id}`)[0].c, 1);
    results.parallel_confirm = 'PASS';

    // Scenario 7a: Controlled lock-order race with project access revocation
    const [aRaceRevoke] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_race_rev`}, 'READY', 'Race revoke', ${`${runTag}_k_race_rev`}) RETURNING id
    `;
    created.analysisIds.push(aRaceRevoke.id);

    const revLocker = spawnSyncedChild('lock_and_revoke', { userId: mgrUser.id, actorId: adminUser.id });
    await revLocker.readyPromise;
    revLocker.go();
    await revLocker.waitMessage('LOCKED');

    const revConfirmer = spawnSyncedChild('confirm', { analysisId: aRaceRevoke.id, actorId: mgrUser.id });
    await revConfirmer.readyPromise;
    revConfirmer.go();
    await new Promise((r) => setTimeout(r, 80));
    revLocker.send({ type: 'COMMIT' });

    const [revDone, revConfDone] = await Promise.all([revLocker.donePromise, revConfirmer.donePromise]);
    assert.equal(revDone.ok, true);
    assert.equal(revConfDone.res.ok, false);
    assert.equal(revConfDone.res.status, 403, 'Scenario 7a: confirmation unblocking after revocation must fail with 403');

    // Properly restore project access via fn_set_user_project_access (NOT UPDATE of deleted row!)
    await sql`SELECT public.fn_set_user_project_access(${mgrUser.id}, false, ARRAY[${proj.id}]::bigint[], ${adminUser.id})`;
    const [accessRestored] = await sql`
      SELECT can_view FROM public.user_project_access WHERE user_id = ${mgrUser.id} AND project_id = ${proj.id}
    `;
    assert.equal(accessRestored?.can_view, true, 'Scenario 7a: project access must be restored with can_view=TRUE');
    results.confirm_vs_revoke_race = 'PASS';

    // Scenario 7b: Controlled lock-order race with user deactivation
    const [aRaceDeact] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_race_deact`}, 'READY', 'Race deact', ${`${runTag}_k_race_deact`}) RETURNING id
    `;
    created.analysisIds.push(aRaceDeact.id);

    const deactLocker = spawnSyncedChild('lock_and_deactivate', { userId: mgrUser.id });
    await deactLocker.readyPromise;
    deactLocker.go();
    await deactLocker.waitMessage('LOCKED');

    const deactConfirmer = spawnSyncedChild('confirm', { analysisId: aRaceDeact.id, actorId: mgrUser.id });
    await deactConfirmer.readyPromise;
    deactConfirmer.go();
    await new Promise((r) => setTimeout(r, 80));
    deactLocker.send({ type: 'COMMIT' });

    const [deactDone, deactConfDone] = await Promise.all([deactLocker.donePromise, deactConfirmer.donePromise]);
    assert.equal(deactDone.ok, true);
    assert.equal(deactConfDone.res.ok, false);
    assert.equal(deactConfDone.res.code, 'ACTOR_INACTIVE', 'Scenario 7b: confirmation unblocking after deactivation must fail with ACTOR_INACTIVE');
    await sql`UPDATE public.users SET is_active = 1 WHERE id = ${mgrUser.id}`;
    results.confirm_vs_deactivate_race = 'PASS';

    // Scenario 8: Forced SQL trigger failure proving INSERT tasks executed before rollback
    const [aTrig] = await sql`
      INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, status, summary, idempotency_key)
      VALUES (${lead.id}, ${proj.id}, ${`${runTag}_c_trig`}, 'READY', 'Trigger summary', ${`${runTag}_k_trig`}) RETURNING id
    `;
    created.analysisIds.push(aTrig.id);

    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION public.fn_${runTag}_fail_update()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.confirmed_task_id IS NOT NULL THEN
          IF NOT EXISTS (SELECT 1 FROM public.tasks WHERE id = NEW.confirmed_task_id) THEN
            RAISE EXCEPTION 'TASK_NOT_INSERTED_BEFORE_TRIGGER';
          END IF;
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
    assert.equal(trigThrew, true, 'Scenario 8: trigger must prove task was inserted before raising FORCED_TRIGGER_ROLLBACK');
    assert.equal((await sql`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = ${lead.id}`)[0].c, tasksBeforeTrig);
    assert.equal((await sql`SELECT confirmed_task_id FROM public.call_ai_analyses WHERE id = ${aTrig.id}`)[0].confirmed_task_id, null);
    results.trigger_rollback = 'PASS';

    // Scenario 9: PostgREST RPC verification
    const postgrestUrl = process.env.TEST_POSTGREST_URL;
    const serviceKey = process.env.TEST_SERVICE_ROLE_KEY;
    const anonKey = process.env.TEST_ANON_KEY;
    const authJwt = process.env.TEST_AUTHENTICATED_JWT;

    const postgrest = { service_role: 'NOT_RUN', anon: 'NOT_RUN', authenticated: 'NOT_RUN' };

    if (postgrestUrl && serviceKey) {
      const srResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          p_analysis_id: aConf.id, p_actor_user_id: mgrUser.id, p_task_type: 'CALL',
          p_title: 'PostgREST SR Check', p_due_at: '2026-12-01T10:00:00Z', p_due_date: '2026-12-01'
        })
      });
      assert.equal(srResp.status, 200);
      assert.equal((await srResp.json()).ok, true);
      postgrest.service_role = 'PASS';
    }

    if (postgrestUrl && anonKey) {
      const anonResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_analysis_id: aConf.id, p_actor_user_id: mgrUser.id })
      });
      assert.ok(anonResp.status === 401 || anonResp.status === 403, `Expected anon 401/403 (404 != denial), got ${anonResp.status}`);
      postgrest.anon = 'PASS';
    }

    if (postgrestUrl && authJwt) {
      const authResp = await fetch(`${postgrestUrl}/rpc/fn_confirm_call_ai_task`, {
        method: 'POST',
        headers: { apikey: anonKey || authJwt, Authorization: `Bearer ${authJwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_analysis_id: aConf.id, p_actor_user_id: mgrUser.id })
      });
      assert.ok(authResp.status === 401 || authResp.status === 403, `Expected authenticated 401/403 (404 != denial), got ${authResp.status}`);
      postgrest.authenticated = 'PASS';
    }

    const allPostgrestPassed = Object.values(postgrest).every((v) => v === 'PASS');
    const overallStatus = allPostgrestPassed ? 'PASS' : 'PARTIAL';
    console.log(JSON.stringify({ status: overallStatus, scenarios: results, postgrest }));
    if (!allPostgrestPassed) {
      process.exitCode = 2;
    }
  } finally {
    killAllActiveChildren();
    const recordCleanup = async (label, fn) => {
      try { await fn(); } catch (e) { cleanupErrors.push(`${label}: ${e.message}`); }
    };
    if (created.triggerCreated) {
      await recordCleanup('drop_trigger', () => sql.unsafe(`
        DROP TRIGGER IF EXISTS trg_${runTag}_fail_update ON public.call_ai_analyses;
        DROP FUNCTION IF EXISTS public.fn_${runTag}_fail_update();
      `));
    }
    if (created.leadIds.length > 0) {
      await recordCleanup('delete_tasks', () => sql`DELETE FROM public.tasks WHERE lead_id = ANY(${created.leadIds})`);
    }
    if (created.analysisIds.length > 0) {
      await recordCleanup('delete_analyses', () => sql`DELETE FROM public.call_ai_analyses WHERE id = ANY(${created.analysisIds})`);
    }
    if (created.leadIds.length > 0) {
      await recordCleanup('delete_leads', () => sql`DELETE FROM public.leads WHERE id = ANY(${created.leadIds})`);
    }
    if (created.userIds.length > 0) {
      await recordCleanup('delete_upa', () => sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${created.userIds})`);
      await recordCleanup('delete_users', () => sql`DELETE FROM public.users WHERE id = ANY(${created.userIds})`);
    }
    if (created.projectId) {
      await recordCleanup('delete_project', () => sql`DELETE FROM public.projects WHERE id = ${created.projectId}`);
    }
    if (created.origSettingsEnabled !== null) {
      await recordCleanup('restore_settings', () => sql`UPDATE public.call_ai_settings SET is_enabled = ${created.origSettingsEnabled} WHERE id = 1`);
    }
    if (cleanupErrors.length > 0) {
      console.error('[verify-gap02c-call-ai-pg] CLEANUP_ERRORS:', cleanupErrors);
      process.exitCode = 1;
    }
    await sql.end({ timeout: 2 }).catch(() => {});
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
  } else if (mode === 'lock_and_revoke' || mode === 'lock_and_deactivate') {
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM public.users WHERE id = ${payload.userId} FOR UPDATE`;
      process.send({ type: 'LOCKED' });
      await new Promise((resolve) => process.once('message', (m) => { if (m?.type === 'COMMIT') resolve(); }));
      if (mode === 'lock_and_revoke') {
        await tx`SELECT public.fn_set_user_project_access(${payload.userId}, false, ARRAY[]::bigint[], ${payload.actorId})`;
      } else {
        await tx`UPDATE public.users SET is_active = 0 WHERE id = ${payload.userId}`;
      }
    });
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
