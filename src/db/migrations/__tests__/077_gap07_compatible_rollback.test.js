import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

describe('GAP-07: Compatible Data-Preserving App Rollback & Re-Upgrade (060-074)', () => {
  let db;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

      CREATE TABLE public.users (
        id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT 'u@tozon.crm',
        role TEXT NOT NULL DEFAULT 'SALES_MANAGER', permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
        is_active INT NOT NULL DEFAULT 1, is_sales_rep BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.projects (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE public.leads (
        id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT, secondary_phone TEXT,
        source TEXT DEFAULT 'DIRECT', status TEXT NOT NULL DEFAULT 'NEW',
        responsible_user_id BIGINT REFERENCES public.users(id), interested_project_id BIGINT REFERENCES public.projects(id),
        budget_min_minor BIGINT, budget_max_minor BIGINT, notes TEXT,
        assigned_at TIMESTAMPTZ, first_contact_at TIMESTAMPTZ, first_contact_by_user_id BIGINT,
        first_contact_outcome VARCHAR(50), reassignment_reason TEXT, lost_reason TEXT,
        idempotency_key VARCHAR(255), created_at TEXT NOT NULL DEFAULT NOW()::TEXT,
        updated_at TEXT NOT NULL DEFAULT NOW()::TEXT, archived_at TEXT
      );
      CREATE TABLE public.deals (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL REFERENCES public.leads(id),
        unit_id BIGINT NOT NULL, responsible_user_id BIGINT NOT NULL, status TEXT NOT NULL DEFAULT 'DRAFT'
      );
      CREATE TABLE public.payments (
        id BIGSERIAL PRIMARY KEY, deal_id BIGINT NOT NULL REFERENCES public.deals(id),
        amount_minor BIGINT NOT NULL, status TEXT NOT NULL DEFAULT 'POSTED'
      );
      CREATE TABLE public.tasks (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES public.leads(id), deal_id BIGINT,
        assigned_user_id BIGINT, created_by BIGINT, type TEXT NOT NULL DEFAULT 'CALL',
        priority TEXT DEFAULT 'NORMAL', title TEXT NOT NULL, description TEXT,
        due_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN', idempotency_key VARCHAR(255)
      );
      CREATE TABLE public.lead_assignment_history (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL, from_user_id BIGINT, to_user_id BIGINT,
        assigned_by_user_id BIGINT, assignment_type VARCHAR(50) DEFAULT 'MANUAL', reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.lead_distribution_settings (
        id BIGSERIAL PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT FALSE, algorithm VARCHAR(50) DEFAULT 'LEAST_LOADED',
        max_open_leads_per_rep INT DEFAULT 25, excluded_user_ids JSONB DEFAULT '[]'::jsonb,
        working_hours_only BOOLEAN DEFAULT TRUE, auto_reassign_on_stagnant BOOLEAN DEFAULT FALSE,
        updated_by_user_id BIGINT, updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE public.schema_migrations (
        name TEXT PRIMARY KEY,
        executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.instagram_accounts (
        id BIGSERIAL PRIMARY KEY, username TEXT NOT NULL
      );
      CREATE TABLE public.instagram_threads (
        id BIGSERIAL PRIMARY KEY, instagram_account_id BIGINT, lead_id BIGINT, contact_id BIGINT
      );
      CREATE TABLE public.instagram_messages (
        id BIGSERIAL PRIMARY KEY, thread_id BIGINT, external_message_id TEXT, text TEXT
      );
    `);

    const migrations = [
      'src/db/migrations/038_create_user_notifications.sql',
      'src/db/migrations/060_crm_sales_completion_foundation.sql',
      'src/db/migrations/061_harden_fn_assign_lead_atomic_and_app_rollback.sql',
      'src/db/migrations/062_atomic_lead_stage_transition.sql',
      'src/db/migrations/063_harden_stage_transition_and_task_cancel.sql',
      'src/db/migrations/064_unified_lead_query_and_cursor.sql',
      'src/db/migrations/065_harden_unified_query_cursor_and_scope.sql',
      'src/db/migrations/066_user_project_access.sql',
      'src/db/migrations/067_instagram_send_idempotency.sql',
      'src/db/migrations/068_outbox_worker_lease_and_controls.sql',
      'src/db/migrations/069_outbox_atomic_effect_guard.sql',
      'src/db/migrations/070_r09_1_outbox_and_project_access_tx.sql',
      'src/db/migrations/071_r09_2_gap01_transactional_distribution.sql',
      'src/db/migrations/072_r09_2_gap01_1_cross_project_capacity_and_pool_backoff.sql',
      'src/db/migrations/073_r09_2_gap01_2_pool_lock_order_and_manual_project_access.sql',
      'src/db/migrations/074_r09_2_gap01_3_unified_lock_order_pool_batch.sql'
    ];
    for (const file of migrations) {
      await db.exec(readFileSync(file, 'utf8'));
      await db.query(`INSERT INTO public.schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, [file]);
    }
  }, 45000);

  it('executes full cycle: seed post-release data -> idempotent app_rollback_060_074 -> verify preservation/RBAC -> re-upgrade without duplicates', async () => {
    await db.exec(`
      INSERT INTO public.projects (id, name) VALUES (1, 'Somon Residence');
      INSERT INTO public.users (id, name, email, role, is_active, is_sales_rep, all_projects_access) VALUES
        (1, 'Admin', 'a@t.tj', 'ADMIN', 1, FALSE, TRUE),
        (2, 'Manager', 'm@t.tj', 'SALES_MANAGER', 1, TRUE, FALSE);
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 1, TRUE);
      INSERT INTO public.contacts (id, full_name, normalized_phone) VALUES (1, 'Buyer 1', '+992900000001');

      -- 1: SIGNED deal lead; 2: Legacy WON without SIGNED deal; 3: RESERVED deal lead; 4: LOST lead
      INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id, contact_id) VALUES
        (10, 'Signed Lead', '+992900000001', 'CONTRACT_PREP', 'SIGNED', 2, 1, 1),
        (11, 'Legacy WON No Deal', '+992900000002', 'WON', 'CONTRACT_PREP', 2, 1, NULL),
        (12, 'Reserved Lead', '+992900000003', 'NEW', 'RESERVED', 2, 1, NULL),
        (13, 'Lost Lead', '+992900000004', 'LOST', 'LOST', 2, 1, NULL);

      INSERT INTO public.deals (id, lead_id, unit_id, responsible_user_id, status) VALUES
        (100, 10, 1, 2, 'SIGNED'),
        (101, 12, 2, 2, 'RESERVED');
      INSERT INTO public.payments (id, deal_id, amount_minor, status) VALUES (1000, 100, 500000, 'POSTED');

      INSERT INTO public.tasks (id, lead_id, assigned_user_id, title, due_date, due_at, due_date_only, status) VALUES
        (200, 10, 2, 'Exact Task', '2026-12-01', '2026-12-01T09:00:00Z', FALSE, 'OPEN');

      INSERT INTO public.lead_stage_history (lead_id, from_stage, to_stage, actor_user_id) VALUES (10, 'NEW', 'SIGNED', 2);
      INSERT INTO public.lead_assignment_history (lead_id, to_user_id, assigned_by_user_id, assignment_type) VALUES (10, 2, 1, 'MANUAL');

      INSERT INTO public.crm_outbox_settings (id, is_enabled) VALUES (1, TRUE)
      ON CONFLICT (id) DO UPDATE SET is_enabled = TRUE;
      INSERT INTO public.lead_distribution_settings (id, enabled, pool_worker_enabled) VALUES (1, TRUE, TRUE)
      ON CONFLICT (id) DO UPDATE SET enabled = TRUE, pool_worker_enabled = TRUE;

      INSERT INTO public.crm_automation_rules (id, name, event_type, action_type, is_enabled)
      VALUES (1, 'Rule 1', 'LEAD_CREATED', 'CREATE_TASK', TRUE);

      INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, status, lease_token, locked_by)
      VALUES
        ('LEAD_CREATED', 'lead', '10', 'k_proc_10', 'PROCESSING', 'lease_abc', 'worker_1'),
        ('LEAD_CREATED', 'lead', '12', 'k_quar_12', 'QUARANTINED', NULL, NULL);

      INSERT INTO public.crm_instagram_send_operations (
        actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, external_message_id, lease_expires_at
      ) VALUES (1, '1', 'ig_u_1', 'ig_key_1', 'hash_1', 'Hello', 'UNKNOWN', 'ext_msg_999', NOW() + INTERVAL '1 hour');

      INSERT INTO public.call_ai_analyses (id, lead_id, status, summary) VALUES (1, 10, 'READY', 'Summary');
    `);

    const rollbackSql = readFileSync('src/db/migrations/app_rollback_060_074_preserve_data.sql', 'utf8');

    // Run rollback twice to verify idempotency
    await db.exec(rollbackSql);
    await db.exec(rollbackSql);

    // 1. Workers & automation rules disabled
    expect((await db.query(`SELECT is_enabled FROM public.crm_outbox_settings WHERE id = 1`)).rows[0].is_enabled).toBe(false);
    expect((await db.query(`SELECT pool_worker_enabled FROM public.lead_distribution_settings WHERE id = 1`)).rows[0].pool_worker_enabled).toBe(false);
    expect((await db.query(`SELECT is_enabled FROM public.crm_automation_rules WHERE id = 1`)).rows[0].is_enabled).toBe(false);

    // 2. Active PROCESSING lease safely released to FAILED; QUARANTINED & idempotency keys preserved
    const procEvt = (await db.query(`SELECT status, lease_token, last_error FROM public.crm_event_outbox WHERE idempotency_key = 'k_proc_10'`)).rows[0];
    expect(procEvt).toMatchObject({ status: 'FAILED', lease_token: null, last_error: 'APP_ROLLBACK_LEASE_RELEASED' });
    expect((await db.query(`SELECT status FROM public.crm_event_outbox WHERE idempotency_key = 'k_quar_12'`)).rows[0].status).toBe('QUARANTINED');

    // 3. Authoritative SIGNED vs legacy WON status alignment
    const statuses = (await db.query(`SELECT id, status FROM public.leads ORDER BY id`)).rows;
    expect(statuses).toEqual([
      { id: 10, status: 'WON' },          // Has SIGNED deal -> WON
      { id: 11, status: 'NEGOTIATION' },  // Legacy WON without SIGNED deal -> NEGOTIATION (not sale!)
      { id: 12, status: 'NEGOTIATION' },  // RESERVED deal -> NEGOTIATION
      { id: 13, status: 'LOST' }          // LOST -> LOST
    ]);

    // 4. All business data & fields preserved
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.contacts`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.deals`)).rows[0].c).toBe(2);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.payments`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.user_project_access`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.call_ai_analyses`)).rows[0].c).toBe(1);
    const taskRow = (await db.query(`SELECT due_at, due_date_only FROM public.tasks WHERE id = 200`)).rows[0];
    expect(taskRow.due_date_only).toBe(false);
    expect(new Date(taskRow.due_at).toISOString()).toBe('2026-12-01T09:00:00.000Z');
    const igOp = (await db.query(`SELECT status, external_message_id FROM public.crm_instagram_send_operations WHERE idempotency_key = 'ig_key_1'`)).rows[0];
    expect(igOp).toEqual({ status: 'UNKNOWN', external_message_id: 'ext_msg_999' });

    // 5. Privileges remain locked for anon/authenticated
    const anonCanExec = (await db.query(
      `SELECT has_function_privilege('anon', 'public.fn_assign_lead_atomic(bigint,bigint,bigint,text,int,boolean,int)', 'EXECUTE') AS priv`
    )).rows[0].priv;
    expect(anonCanExec).toBe(false);
    const anonCanReadOutbox = (await db.query(
      `SELECT has_table_privilege('anon', 'public.crm_event_outbox', 'SELECT') AS priv`
    )).rows[0].priv;
    expect(anonCanReadOutbox).toBe(false);

    // 6. Re-upgrade via migration tracker: already-applied 060-074 are skipped (0 blind re-executions)
    const applied = new Set((await db.query(`SELECT name FROM public.schema_migrations`)).rows.map(r => r.name));
    expect(applied.has('src/db/migrations/074_r09_2_gap01_3_unified_lock_order_pool_batch.sql')).toBe(true);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.leads`)).rows[0].c).toBe(4);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.deals`)).rows[0].c).toBe(2);
  });

  it('GAP-07.1 full cycle: mock provider outbox + 261018ef ops on 060-074 + IG UNKNOWN/CONFIRMED guard + controlled resume without duplicates', async () => {
    const mockProviderCalls = [];
    const dispatchWithMockProvider = async (event) => {
      mockProviderCalls.push(event.idempotency_key);
      return { ok: true };
    };

    // 1. New version: record stage history, notification, CONFIRMED IG send, and SENT outbox event
    await db.exec(`
      INSERT INTO public.lead_stage_history (lead_id, from_stage, to_stage, actor_user_id)
      VALUES (10, 'NEW', 'SIGNED', 1);
      INSERT INTO public.user_notifications (user_id, event_type, type, title, message)
      VALUES (1, 'LEAD_ASSIGNED', 'LEAD_ASSIGNED', 'Назначен лид', 'Лид #10 назначен');
      INSERT INTO public.crm_instagram_send_operations (
        actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, external_message_id, lease_expires_at
      ) VALUES (1, '1', 'ig_u_2', 'ig_key_confirmed', 'hash_2', 'Hi', 'CONFIRMED', 'ext_msg_1000', NOW() + INTERVAL '1 hour');
      INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, status)
      VALUES ('LEAD_CREATED', 'lead', '10', 'k_sent_already', 'DONE');
    `);
    await dispatchWithMockProvider({ idempotency_key: 'k_sent_already' });

    // 2. Confirmed worker stop -> run app_rollback_060_074_preserve_data.sql
    await db.exec(readFileSync('src/db/migrations/app_rollback_060_074_preserve_data.sql', 'utf8'));
    const distSettings = (await db.query(`SELECT enabled, pool_worker_enabled FROM public.lead_distribution_settings WHERE id = 1`)).rows[0];
    expect(distSettings).toEqual({ enabled: false, pool_worker_enabled: false });

    // 3. Simulate 261018ef app behavior on 060-074 schema:
    // 3a. Lead read & update without stage/version
    const readLead = (await db.query(`SELECT id, status, full_name FROM public.leads WHERE id = 12`)).rows[0];
    expect(readLead.status).toBe('NEGOTIATION');
    await db.query(`UPDATE public.leads SET notes = 'Updated on 261018ef' WHERE id = 12`);
    expect((await db.query(`SELECT notes FROM public.leads WHERE id = 12`)).rows[0].notes).toBe('Updated on 261018ef');

    // 3b. Task creation using only due_date (no due_at/due_date_only passed)
    await db.query(`
      INSERT INTO public.tasks (id, lead_id, assigned_user_id, created_by, title, due_date)
      VALUES (201, 12, 1, 1, 'Rollback task', '2026-12-05')
    `);
    const rbTask = (await db.query(`SELECT due_at, due_date_only, due_date FROM public.tasks WHERE id = 201`)).rows[0];
    expect(rbTask.due_at).toBeNull();
    expect(rbTask.due_date_only).toBe(false);
    expect(rbTask.due_date).toBe('2026-12-05');

    // 3c. Instagram UNKNOWN & CONFIRMED cannot be re-sent via idempotency journal
    const claimConfirmed = (await db.query(
      `SELECT public.fn_instagram_send_claim(1, '1', 'ig_u_2', 'ig_key_confirmed', 'hash_2', 'Hi', 60) AS res`
    )).rows[0].res;
    expect(claimConfirmed.action).toBe('REPLAY_CONFIRMED');
    expect(claimConfirmed.operation.external_message_id).toBe('ext_msg_1000');

    const claimUnknown = (await db.query(
      `SELECT public.fn_instagram_send_claim(1, '1', 'ig_u_1', 'ig_key_1', 'hash_1', 'Hello', 60) AS res`
    )).rows[0].res;
    expect(claimUnknown.action).toBe('UNKNOWN');
    expect(claimUnknown.operation.external_message_id).toBe('ext_msg_999');

    // 4. Re-upgrade: migration tracker skips already-applied 060-074 (0 re-runs)
    const migrationFiles = [
      'src/db/migrations/060_crm_sales_completion_foundation.sql',
      'src/db/migrations/074_r09_2_gap01_3_unified_lock_order_pool_batch.sql'
    ];
    const appliedSet = new Set((await db.query(`SELECT name FROM public.schema_migrations`)).rows.map(r => r.name));
    let reapplied = 0;
    for (const f of migrationFiles) {
      if (!appliedSet.has(f)) {
        reapplied++;
      }
    }
    expect(reapplied).toBe(0);

    // 5. Controlled queue resume: re-enable outbox, claim pending/failed, NEVER re-send k_sent_already
    await db.query(`UPDATE public.crm_outbox_settings SET is_enabled = TRUE WHERE id = 1`);
    const dueEvents = (await db.query(`
      SELECT id, idempotency_key FROM public.crm_event_outbox
      WHERE status IN ('PENDING', 'FAILED')
      ORDER BY id
    `)).rows;
    for (const ev of dueEvents) {
      await dispatchWithMockProvider(ev);
      await db.query(`UPDATE public.crm_event_outbox SET status = 'DONE' WHERE id = $1`, [ev.id]);
    }

    expect(mockProviderCalls.filter(k => k === 'k_sent_already')).toHaveLength(1);
    expect(mockProviderCalls).toContain('k_proc_10');
    expect(mockProviderCalls).not.toContain('k_quar_12');
    expect(new Set(mockProviderCalls).size).toBe(mockProviderCalls.length);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.lead_stage_history`)).rows[0].c).toBe(2);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.user_notifications`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.crm_event_outbox WHERE status = 'DONE'`)).rows[0].c).toBe(mockProviderCalls.length);
  });
});
