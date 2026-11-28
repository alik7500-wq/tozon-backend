/**
 * Reproducible PostgreSQL + PostgREST RPC verification for GAP-07 / GAP-07.1 / GAP-07.2.
 * Requires explicit disposable TEST_DATABASE_URL (never touches production).
 * Optional POSTGREST_URL + keys:
 *   - POSTGREST_SERVICE_ROLE_KEY: tests legacy 6-param RPC (no p_expected_version) AND new 7-param CAS RPC + DB state/history
 *   - POSTGREST_ANON_KEY: tests negative anon RPC call with real 6-param payload (404 is NOT valid proof; expects 401/403)
 *   - POSTGREST_AUTH_TOKEN: tests negative authenticated RPC call with real 6-param payload (expects 401/403)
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
      SELECT has_function_privilege(${role}, 'public.fn_assign_lead_atomic(bigint,bigint,bigint,text,integer,boolean,integer)', 'EXECUTE') AS priv
    `;
    assert.equal(priv, false, `${role} must NOT have EXECUTE on fn_assign_lead_atomic`);
  }

  const postgrestUrl = process.env.POSTGREST_URL;
  if (!postgrestUrl) {
    console.log('[verify-gap07-rollback-pg] PostgREST RPC HTTP checks NOT_RUN: POSTGREST_URL is not set');
  } else {
    const anonKey = process.env.POSTGREST_ANON_KEY;
    const authToken = process.env.POSTGREST_AUTH_TOKEN;
    const serviceKey = process.env.POSTGREST_SERVICE_ROLE_KEY;

    const sample6ParamPayload = {
      p_lead_id: 1,
      p_target_user_id: 1,
      p_actor_user_id: 1,
      p_reason: 'GAP-07.2 negative check',
      p_max_capacity: 25,
      p_is_manual: true
    };

    // 1. Negative check: anon (requires POSTGREST_ANON_KEY so gateway 401 for missing key is NOT mistaken for EXECUTE denial)
    if (!anonKey) {
      console.log('[verify-gap07-rollback-pg] PostgREST anon negative check NOT_RUN: POSTGREST_ANON_KEY is not set');
    } else {
      const anonResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`
        },
        body: JSON.stringify(sample6ParamPayload)
      });
      assert.ok(
        [401, 403].includes(anonResp.status),
        `PostgREST anon RPC call must return 401/403 (404 is not valid protection proof), got ${anonResp.status}`
      );
    }

    // 2. Negative check: authenticated user
    if (!authToken || !anonKey) {
      console.log('[verify-gap07-rollback-pg] PostgREST authenticated negative check NOT_RUN: POSTGREST_AUTH_TOKEN or POSTGREST_ANON_KEY is not set');
    } else {
      const authResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify(sample6ParamPayload)
      });
      assert.ok(
        [401, 403].includes(authResp.status),
        `PostgREST authenticated RPC call must return 401/403 (404 is not valid protection proof), got ${authResp.status}`
      );
    }

    // 3. Authorized service_role calls: legacy 6-param (no p_expected_version) AND new 7-param CAS
    if (!serviceKey) {
      console.log('[verify-gap07-rollback-pg] PostgREST authorized service_role check NOT_RUN: POSTGREST_SERVICE_ROLE_KEY is not set');
    } else {
      const suffix = Date.now();
      const [project] = await sql`
        INSERT INTO public.projects (name) VALUES (${`gap07_proj_${suffix}`}) RETURNING id
      `;
      const [user] = await sql`
        INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access)
        VALUES (${`gap07_mgr_${suffix}`}, ${`gap07_mgr_${suffix}@test.local`}, 'hash', 'SALES_MANAGER', 1, TRUE, FALSE)
        RETURNING id
      `;
      await sql`
        INSERT INTO public.user_project_access (user_id, project_id, can_view)
        VALUES (${user.id}, ${project.id}, TRUE)
      `;
      const [lead] = await sql`
        INSERT INTO public.leads (full_name, phone, status, stage, version, interested_project_id)
        VALUES (${`gap07_lead_${suffix}`}, ${`+992900${String(suffix).slice(-6)}`}, 'NEW', 'NEW', 1, ${project.id})
        RETURNING id
      `;

      const svcHeaders = {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      };

      try {
        // 3a. Legacy 6-param named call (without p_expected_version)
        const legacyResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
          method: 'POST',
          headers: svcHeaders,
          body: JSON.stringify({
            p_lead_id: lead.id,
            p_target_user_id: user.id,
            p_actor_user_id: user.id,
            p_reason: 'GAP-07.2 legacy 6-param RPC',
            p_max_capacity: 50,
            p_is_manual: true
          })
        });
        assert.equal(legacyResp.status, 200, `Legacy 6-param RPC call must return 200, got ${legacyResp.status}`);
        const legacyBody = await legacyResp.json();
        assert.equal(legacyBody?.success, true);
        assert.equal(legacyBody?.status, 'ASSIGNED', `Expected ASSIGNED, got ${JSON.stringify(legacyBody)}`);
        assert.equal(Number(legacyBody?.version), 2);

        const [afterLegacy] = await sql`
          SELECT responsible_user_id, version FROM public.leads WHERE id = ${lead.id}
        `;
        assert.equal(Number(afterLegacy.responsible_user_id), Number(user.id));
        assert.equal(Number(afterLegacy.version), 2);

        // 3b. Stale CAS call (p_expected_version = 1 when DB is at 2) -> VERSION_CONFLICT
        const staleResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
          method: 'POST',
          headers: svcHeaders,
          body: JSON.stringify({
            p_lead_id: lead.id,
            p_target_user_id: null,
            p_actor_user_id: user.id,
            p_reason: 'GAP-07.2 stale CAS',
            p_max_capacity: 50,
            p_is_manual: true,
            p_expected_version: 1
          })
        });
        assert.equal(staleResp.status, 200);
        const staleBody = await staleResp.json();
        assert.equal(staleBody?.success, false);
        assert.equal(staleBody?.error_code, 'VERSION_CONFLICT');

        // 3c. Valid 7-param CAS call (p_expected_version = 2 -> unassign to pool) -> version = 3 + 2 history rows
        const casResp = await fetch(`${postgrestUrl}/rpc/fn_assign_lead_atomic`, {
          method: 'POST',
          headers: svcHeaders,
          body: JSON.stringify({
            p_lead_id: lead.id,
            p_target_user_id: null,
            p_actor_user_id: user.id,
            p_reason: 'GAP-07.2 valid CAS',
            p_max_capacity: 50,
            p_is_manual: true,
            p_expected_version: 2
          })
        });
        assert.equal(casResp.status, 200);
        const casBody = await casResp.json();
        assert.equal(casBody?.success, true);
        assert.equal(Number(casBody?.version), 3);

        const [afterCas] = await sql`
          SELECT responsible_user_id, version FROM public.leads WHERE id = ${lead.id}
        `;
        assert.equal(afterCas.responsible_user_id, null);
        assert.equal(Number(afterCas.version), 3);

        const historyRows = await sql`
          SELECT to_user_id, reason FROM public.lead_assignment_history
          WHERE lead_id = ${lead.id}
          ORDER BY id ASC
        `;
        assert.equal(historyRows.length, 2, 'Expected 2 lead_assignment_history rows');
        assert.equal(Number(historyRows[0].to_user_id), Number(user.id));
        assert.equal(historyRows[1].to_user_id, null);
      } finally {
        await sql`DELETE FROM public.lead_assignment_history WHERE lead_id = ${lead.id}`;
        await sql`DELETE FROM public.leads WHERE id = ${lead.id}`;
        await sql`DELETE FROM public.user_project_access WHERE user_id = ${user.id}`;
        await sql`DELETE FROM public.users WHERE id = ${user.id}`;
        await sql`DELETE FROM public.projects WHERE id = ${project.id}`;
      }
    }
  }

  console.log('[verify-gap07-rollback-pg] PASS');
} finally {
  await sql.end();
}
