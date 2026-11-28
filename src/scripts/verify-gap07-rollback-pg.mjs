/**
 * Reproducible PostgreSQL + PostgREST RPC verification for GAP-07 / GAP-07.1 compatible rollback.
 * Requires explicit disposable TEST_DATABASE_URL (never touches production).
 * Optional POSTGREST_URL (+ POSTGREST_SERVICE_ROLE_KEY, POSTGREST_ANON_KEY, POSTGREST_AUTH_TOKEN)
 * to verify authorized RPC call with real params + DB state change, and negative anon/authenticated checks.
 * Note: HTTP 404 is NOT accepted as proof of RPC protection (expects 401 or 403).
 *
 * Usage:
 *   TEST_DATABASE_URL="postgres://..." node server/src/scripts/verify-gap07-rollback-pg.mjs
 */
import postgres from 'postgres';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dbUrl = process.env.TEST_DATABASE_URL;
if (!dbUrl) {
  console.log('[verify-gap07-rollback-pg] NOT_RUN: TEST_DATABASE_URL is not set');
  process.exit(0);
}

const sql = postgres(dbUrl, { max: 2 });

try {
  const rollbackSql = readFileSync('server/src/db/migrations/app_rollback_060_074_preserve_data.sql', 'utf8');
  await sql.unsafe(rollbackSql);

  const [{ is_enabled: outboxEnabled }] = await sql`SELECT is_enabled FROM public.crm_outbox_settings WHERE id = 1`;
  assert.equal(outboxEnabled, false, 'Outbox worker must be disabled after app rollback');

  const [{ enabled: distEnabled, pool_worker_enabled: poolEnabled }] = await sql`
    SELECT enabled, pool_worker_enabled FROM public.lead_distribution_settings WHERE id = 1
  `;
  assert.equal(distEnabled, false, 'Auto-distribution must be disabled after app rollback');
  assert.equal(poolEnabled, false, 'Pool worker must be disabled after app rollback');

  for (const role of ['anon', 'authenticated']) {
    const [{ priv }] = await sql`
      SELECT has_function_privilege(${role}, 'public.fn_assign_lead_atomic(bigint,bigint,bigint,text,int,boolean,int)', 'EXECUTE') AS priv
    `;
    assert.equal(priv, false, `${role} must NOT have EXECUTE on fn_assign_lead_atomic`);
  }

  const postgrestUrl = process.env.POSTGREST_URL;
  if (!postgrestUrl) {
    console.log('[verify-gap07-rollback-pg] PostgREST RPC HTTP check NOT_RUN: POSTGREST_URL is not set');
  } else {
    const anonKey = process.env.POSTGREST_ANON_KEY;
    const authToken = process.env.POSTGREST_AUTH_TOKEN;
    const serviceKey = process.env.POSTGREST_SERVICE_ROLE_KEY;

    // 1. Negative check: anon (404 is NOT proof of protection — require 401/403)
    const anonHeaders = { 'Content-Type': 'application/json' };
    if (anonKey) {
      anonHeaders.apikey = anonKey;
      anonHeaders.Authorization = `Bearer ${anonKey}`;
    }
    const anonResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
      method: 'POST',
      headers: anonHeaders,
      body: JSON.stringify({ p_lead_id: 1, p_target_user_id: 1 })
    });
    assert.ok(
      [401, 403].includes(anonResp.status),
      `PostgREST anon RPC call must return 401/403 (404 is not valid protection proof), got ${anonResp.status}`
    );

    // 2. Negative check: authenticated user
    if (authToken) {
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`
      };
      if (anonKey) authHeaders.apikey = anonKey;
      const authResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ p_lead_id: 1, p_target_user_id: 1 })
      });
      assert.ok(
        [401, 403].includes(authResp.status),
        `PostgREST authenticated RPC call must return 401/403, got ${authResp.status}`
      );
    } else {
      console.log('[verify-gap07-rollback-pg] PostgREST authenticated negative check NOT_RUN: POSTGREST_AUTH_TOKEN is not set');
    }

    // 3. Authorized service_role call with real params & synthetic data + DB state verification
    if (serviceKey) {
      const suffix = Date.now();
      const [user] = await sql`
        INSERT INTO public.users (name, email, password_hash, role, is_active, all_projects_access)
        VALUES (${`gap07_mgr_${suffix}`}, ${`gap07_mgr_${suffix}@test.local`}, 'hash', 'SALES_MANAGER', TRUE, TRUE)
        RETURNING id
      `;
      const [lead] = await sql`
        INSERT INTO public.leads (full_name, phone, status, stage, version)
        VALUES (${`gap07_lead_${suffix}`}, ${`+992900${String(suffix).slice(-6)}`}, 'NEW', 'NEW', 1)
        RETURNING id
      `;

      try {
        const svcResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`
          },
          body: JSON.stringify({
            p_lead_id: lead.id,
            p_target_user_id: user.id,
            p_actor_user_id: user.id,
            p_reason: 'GAP-07.1 PostgREST verify',
            p_expected_version: 1,
            p_force_reassign: false,
            p_max_active_leads: 50
          })
        });
        assert.equal(svcResp.status, 200, `service_role RPC call must return 200, got ${svcResp.status}`);
        const body = await svcResp.json();
        assert.equal(body?.status, 'ASSIGNED', `Expected ASSIGNED result, got ${JSON.stringify(body)}`);

        const [updatedLead] = await sql`
          SELECT responsible_user_id, version FROM public.leads WHERE id = ${lead.id}
        `;
        assert.equal(Number(updatedLead.responsible_user_id), Number(user.id));
        assert.equal(Number(updatedLead.version), 2);
      } finally {
        await sql`DELETE FROM public.lead_assignment_history WHERE lead_id = ${lead.id}`;
        await sql`DELETE FROM public.leads WHERE id = ${lead.id}`;
        await sql`DELETE FROM public.users WHERE id = ${user.id}`;
      }
    } else {
      console.log('[verify-gap07-rollback-pg] PostgREST authorized service_role check NOT_RUN: POSTGREST_SERVICE_ROLE_KEY is not set');
    }
  }

  console.log('[verify-gap07-rollback-pg] PASS');
} finally {
  await sql.end();
}
