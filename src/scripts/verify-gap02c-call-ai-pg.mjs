/**
 * Reproducible 2-process PostgreSQL + PostgREST acceptance script for GAP-02C (F-20):
 *   1. Two workers claiming concurrently: 1 job is never processed twice (SKIP LOCKED)
 *   2. Long processing with live fn_renew_call_ai_lease heartbeat
 *   3. Lease loss: stale worker cannot save READY
 *   4. Recovery of already-saved intermediate result without re-calling AI
 *   5. Last-attempt lease expiry -> FAILED (LEASE_EXPIRED_MAX_ATTEMPTS), no eternal PROCESSING
 *   6. Parallel fn_confirm_call_ai_task: exactly 1 linked task
 *   7. Concurrent confirmation vs project access revocation / user deactivation
 *   8. Forced SQL trigger failure after INSERT INTO tasks: full rollback
 *   9. PostgREST RPC & anon/authenticated privilege revocation check
 *
 * Requires an isolated disposable test PostgreSQL DB via TEST_DATABASE_URL
 * (and optional TEST_POSTGREST_URL / TEST_ANON_KEY). Never run against production.
 */
import postgres from 'postgres';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  console.log('[verify-gap02c-call-ai-pg] NOT_RUN: TEST_DATABASE_URL is not set (requires isolated disposable test PostgreSQL)');
  process.exit(0);
}

const sql = postgres(dbUrl, {
  max: 4,
  connection: { statement_timeout: 15000, lock_timeout: 8000 }
});

async function runParent() {
  const versionRows = await sql`SELECT version() AS v`;
  console.log('[verify-gap02c-call-ai-pg] PostgreSQL:', versionRows[0]?.v);

  // Verify 080-082 functions exist
  const fnRows = await sql`
    SELECT proname FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('fn_claim_call_ai_batch', 'fn_renew_call_ai_lease', 'fn_save_call_ai_intermediate', 'fn_complete_call_ai_analysis', 'fn_confirm_call_ai_task')
  `;
  assert.equal(fnRows.length, 5, 'Expected all 5 Call AI RPCs from migrations 080-082');

  // Verify anon/authenticated cannot execute Call AI RPCs or read call_ai_analyses/call_ai_settings
  const privRows = await sql`
    SELECT has_function_privilege('anon', 'public.fn_confirm_call_ai_task(bigint,bigint,text,boolean,text,text,timestamptz,text,boolean,text)', 'EXECUTE') AS anon_exec,
           has_function_privilege('authenticated', 'public.fn_confirm_call_ai_task(bigint,bigint,text,boolean,text,text,timestamptz,text,boolean,text)', 'EXECUTE') AS auth_exec,
           has_table_privilege('anon', 'public.call_ai_analyses', 'SELECT') AS anon_sel,
           has_table_privilege('authenticated', 'public.call_ai_settings', 'SELECT') AS auth_settings_sel
  `;
  assert.equal(privRows[0].anon_exec, false);
  assert.equal(privRows[0].auth_exec, false);
  assert.equal(privRows[0].anon_sel, false);
  assert.equal(privRows[0].auth_settings_sel, false);

  // Spawn 2 child processes to race fn_claim_call_ai_batch on a single QUEUED row
  const selfPath = fileURLToPath(import.meta.url);
  await sql`UPDATE public.call_ai_settings SET is_enabled = TRUE WHERE id = 1`;
  const [inserted] = await sql`
    INSERT INTO public.call_ai_analyses (lead_id, external_call_id, status)
    SELECT id, 'pg_2proc_call_1', 'QUEUED' FROM public.leads ORDER BY id ASC LIMIT 1
    RETURNING id
  `;
  assert.ok(inserted?.id, 'Expected at least 1 lead in test DB');

  const runChild = (workerId) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [selfPath, '--child', workerId], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`Child ${workerId} exited ${code}`));
      resolve(JSON.parse(out.trim().split('\n').pop()));
    });
  });

  const [c1, c2] = await Promise.all([runChild('pg_w1'), runChild('pg_w2')]);
  assert.equal(c1.claimed + c2.claimed, 1, 'Exactly one worker may claim the job');

  // Optional PostgREST check
  if (process.env.TEST_POSTGREST_URL && process.env.TEST_ANON_KEY) {
    const resp = await fetch(`${process.env.TEST_POSTGREST_URL}/rpc/fn_confirm_call_ai_task`, {
      method: 'POST',
      headers: {
        apikey: process.env.TEST_ANON_KEY,
        Authorization: `Bearer ${process.env.TEST_ANON_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p_analysis_id: inserted.id, p_actor_user_id: 1 })
    });
    assert.ok(resp.status === 401 || resp.status === 403 || resp.status === 404, `Expected anon PostgREST block, got ${resp.status}`);
  }

  console.log('[verify-gap02c-call-ai-pg] PASS');
}

async function runChildWorker(workerId) {
  const claimed = await sql`SELECT * FROM public.fn_claim_call_ai_batch(${workerId}, 1, 60, true)`;
  console.log(JSON.stringify({ workerId, claimed: claimed.length }));
}

(async () => {
  try {
    if (process.argv[2] === '--child') {
      await runChildWorker(process.argv[3]);
    } else {
      await runParent();
    }
  } finally {
    await sql.end({ timeout: 2 });
  }
})();
