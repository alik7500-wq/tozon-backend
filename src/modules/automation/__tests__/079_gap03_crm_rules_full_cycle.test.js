import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { OutboxWorkerService } from '../../outbox/outboxWorker.service.js';

const mockState = vi.hoisted(() => ({
  db: null,
  currentUser: { id: 1, role: 'ADMIN', all_projects_access: true }
}));

function createPgliteAdapter(db) {
  return {
    from(table) {
      const state = { table, cols: '*', selectOpts: {}, filters: [], inFilters: [], isNullCols: [], orderCol: null, orderAsc: true, limitVal: null, singleMode: null, insertRows: null, updateData: null };
      const builder = {
        select(cols = '*', opts = {}) { state.cols = cols; state.selectOpts = opts || {}; return builder; },
        insert(rows) { state.insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
        update(data) { state.updateData = data; return builder; },
        eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
        gt(col, val) { state.filters.push({ op: '>', col, val }); return builder; },
        in(col, vals) { state.inFilters.push({ col, vals }); return builder; },
        is(col, val) { if (val === null) state.isNullCols.push(col); return builder; },
        order(col, { ascending = true } = {}) { state.orderCol = col; state.orderAsc = ascending; return builder; },
        limit(n) { state.limitVal = n; return builder; },
        single() { state.singleMode = 'single'; return builder; },
        maybeSingle() { state.singleMode = 'maybe'; return builder; },
        async then(resolve) {
          try {
            if (state.insertRows) {
              const row = state.insertRows[0];
              const keys = Object.keys(row);
              const cols = keys.join(', ');
              const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
              const vals = keys.map((k) => (typeof row[k] === 'object' && row[k] !== null ? JSON.stringify(row[k]) : row[k]));
              const res = await db.query(`INSERT INTO public.${state.table} (${cols}) VALUES (${placeholders}) RETURNING *`, vals);
              const out = res.rows[0];
              return resolve({ data: state.singleMode ? out : res.rows, error: null });
            }

            const params = [];
            const whereParts = [];
            for (const f of state.filters) {
              params.push(f.val);
              whereParts.push(`${f.col} ${f.op} $${params.length}`);
            }
            for (const inf of state.inFilters) {
              params.push(inf.vals);
              whereParts.push(`${inf.col} = ANY($${params.length})`);
            }
            for (const c of state.isNullCols) {
              whereParts.push(`${c} IS NULL`);
            }
            const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

            if (state.updateData) {
              const keys = Object.keys(state.updateData);
              const setParts = keys.map((k) => {
                params.push(typeof state.updateData[k] === 'object' && state.updateData[k] !== null ? JSON.stringify(state.updateData[k]) : state.updateData[k]);
                return `${k} = $${params.length}`;
              });
              const res = await db.query(`UPDATE public.${state.table} SET ${setParts.join(', ')} ${whereSql} RETURNING *`, params);
              const out = state.singleMode ? (res.rows[0] || null) : res.rows;
              return resolve({ data: out, error: null });
            }

            if (state.selectOpts?.count === 'exact' && state.selectOpts?.head) {
              const countRes = await db.query(`SELECT COUNT(*)::int AS c FROM public.${state.table} ${whereSql}`, params);
              return resolve({ data: null, count: countRes.rows[0].c, error: null });
            }

            const orderSql = state.orderCol ? `ORDER BY ${state.orderCol} ${state.orderAsc ? 'ASC' : 'DESC'}` : '';
            const limitSql = state.limitVal ? `LIMIT ${Number(state.limitVal)}` : '';
            const res = await db.query(`SELECT * FROM public.${state.table} ${whereSql} ${orderSql} ${limitSql}`, params);
            if (state.singleMode === 'maybe') return resolve({ data: res.rows[0] || null, error: null });
            if (state.singleMode === 'single') return resolve({ data: res.rows[0], error: null });
            return resolve({ data: res.rows, error: null });
          } catch (error) {
            return resolve({ data: null, error });
          }
        }
      };
      return builder;
    },
    async rpc(fnName, params) {
      if (fnName === 'fn_apply_outbox_effect') {
        const res = await db.query(
          `SELECT public.fn_apply_outbox_effect($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS res`,
          [
            params.p_event_id, params.p_lease_token, params.p_expected_lead_id,
            params.p_expected_assigned_user_id, params.p_require_open,
            JSON.stringify(params.p_tasks || []), JSON.stringify(params.p_notifications || []),
            JSON.stringify(params.p_rule_executions || [])
          ]
        );
        return { data: res.rows[0].res, error: null };
      }
      return { data: null, error: null };
    }
  };
}

vi.mock('../../../db/connection.js', () => ({
  getServiceDB: () => createPgliteAdapter(mockState.db),
  getDB: () => createPgliteAdapter(mockState.db)
}));

vi.mock('../../../middleware/auth.middleware.js', () => ({
  protect: (req, _res, next) => { req.user = mockState.currentUser; next(); },
  restrictTo: (...roles) => (req, res, next) => {
    if (!roles.includes(req.user?.role)) return res.status(403).json({ status: 'error', message: 'Forbidden' });
    next();
  }
}));

import { automationRouter } from '../automation.router.js';

describe('GAP-03: /crm-rules API, Shared Evaluator Preview, Scope, Versioning & Outbox Execution (079)', () => {
  let app;

  beforeAll(async () => {
    const db = new PGlite();
    mockState.db = db;

    await db.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

      CREATE TABLE public.users (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'SALES_MANAGER', is_active INT NOT NULL DEFAULT 1, is_sales_rep BOOLEAN NOT NULL DEFAULT TRUE);
      CREATE TABLE public.projects (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE public.leads (
        id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT, source TEXT DEFAULT 'DIRECT', status TEXT NOT NULL DEFAULT 'NEW',
        responsible_user_id BIGINT REFERENCES public.users(id), interested_project_id BIGINT REFERENCES public.projects(id),
        budget_min_minor BIGINT, budget_max_minor BIGINT, notes TEXT, assigned_at TIMESTAMPTZ,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT, updated_at TEXT NOT NULL DEFAULT NOW()::TEXT, archived_at TEXT
      );
      CREATE TABLE public.tasks (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES public.leads(id), assigned_user_id BIGINT, created_by BIGINT,
        type TEXT NOT NULL DEFAULT 'CALL', priority TEXT DEFAULT 'NORMAL', title TEXT NOT NULL, description TEXT,
        due_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN', idempotency_key VARCHAR(255)
      );
      CREATE TABLE public.lead_assignment_history (id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL, to_user_id BIGINT);
      CREATE TABLE public.deals (id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES public.leads(id), status TEXT NOT NULL DEFAULT 'DRAFT');
      CREATE TABLE public.lead_distribution_settings (id BIGSERIAL PRIMARY KEY, enabled BOOLEAN DEFAULT FALSE);
    `);

    await db.exec(readFileSync('src/db/migrations/038_create_user_notifications.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/060_crm_sales_completion_foundation.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/066_user_project_access.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/068_outbox_worker_lease_and_controls.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/069_outbox_atomic_effect_guard.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/079_gap03_crm_rules_hardening.sql', 'utf8'));

    await db.exec(`
      INSERT INTO public.users (id, name, role, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', TRUE),
        (2, 'Менеджер', 'SALES_MANAGER', FALSE),
        (3, 'Директор П10', 'DIRECTOR', FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon'), (20, 'Plaza');
      INSERT INTO public.user_project_access (user_id, project_id) VALUES (2, 10), (3, 10);
      INSERT INTO public.leads (id, full_name, source, source_code, status, stage, responsible_user_id, interested_project_id, budget_max_minor) VALUES
        (101, 'IG Lead P10', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 2, 10, 5000000),
        (102, 'Phone Lead P10', 'PHONE', 'PHONE', 'NEW', 'NEW', 2, 10, 5000000),
        (103, 'IG Lead P20', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 2, 20, 5000000);
    `);

    app = express();
    app.use(express.json());
    app.use('/api/automation', automationRouter);
  }, 40000);

  it('1. Rejects invalid condition/action, enforces project scope & version conflict, creates disabled -> previews without side effects -> toggles -> executes once idempotently', async () => {
    const db = mockState.db;
    mockState.currentUser = { id: 1, role: 'ADMIN', all_projects_access: true };

    // 1a. Reject unknown condition key & unsupported action
    const badCond = await request(app).post('/api/automation/crm-rules').send({
      name: 'Bad', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', conditions_json: { sql_eval: 'DROP TABLE' }
    });
    expect(badCond.status).toBe(400);
    const badAct = await request(app).post('/api/automation/crm-rules').send({
      name: 'Bad Act', event_type: 'LEAD_CREATED', action_type: 'NOTIFY_SUPERVISOR'
    });
    expect(badAct.status).toBe(400);

    // 1b. Restricted DIRECTOR (project 10 only) cannot create rule for project 20 or global (null)
    mockState.currentUser = { id: 3, role: 'DIRECTOR', all_projects_access: false, allowed_project_ids: [10] };
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'Foreign', project_id: 20, event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK'
    })).status).toBe(403);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'Global', project_id: null, event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK'
    })).status).toBe(403);

    // 1c. Create valid rule in project 10 for source INSTAGRAM -> saved disabled (is_enabled: false, version: 1)
    const createdRes = await request(app).post('/api/automation/crm-rules').send({
      name: 'IG Follow-up',
      project_id: 10,
      source_code: 'INSTAGRAM',
      event_type: 'LEAD_CREATED',
      conditions_json: { stage: 'NEW' },
      action_type: 'CREATE_TASK',
      action_params_json: { sla_minutes: 45, title: 'IG Задача' }
    });
    expect(createdRes.status).toBe(201);
    const rule = createdRes.body.data.rule;
    expect(rule.is_enabled).toBe(false);
    expect(rule.version).toBe(1);

    // 1d. Preview without enabling -> evaluates project 10 leads (matches 101 IG, skips 102 PHONE), ZERO side effects!
    const prevRes = await request(app).post(`/api/automation/crm-rules/${rule.id}/preview`).send({});
    expect(prevRes.status).toBe(200);
    expect(prevRes.body.data.dryRun).toBe(true);
    expect(prevRes.body.data.sideEffects).toBe('NONE');
    expect(prevRes.body.data.estimatedAffectedCount).toBe(1);
    expect(prevRes.body.data.sampleLeadIds).toEqual([101]);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(0);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.crm_automation_executions`)).rows[0].c).toBe(0);

    // 1e. Stale expected_version on toggle -> 409 VERSION_CONFLICT
    const conflictToggle = await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 99 });
    expect(conflictToggle.status).toBe(409);

    // 1f. Explicit toggle to enabled (version -> 2)
    const toggleRes = await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 1 });
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.data.rule.is_enabled).toBe(true);
    expect(toggleRes.body.data.rule.version).toBe(2);

    // 1g. Process synthetic outbox event for Lead 101 (IG) -> executes rule + mandatory primary task; replay -> idempotent (no duplicate!)
    const adapter = createPgliteAdapter(db);
    await db.exec(`
      INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, lease_token, lease_expires_at, locked_by)
      VALUES
        ('LEAD_CREATED', 'lead', '101', 'evt_101', '{"lead_id":101,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lease_1', NOW() + interval '5 minutes', 'test_worker'),
        ('LEAD_CREATED', 'lead', '102', 'evt_102', '{"lead_id":102,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lease_2', NOW() + interval '5 minutes', 'test_worker');
    `);
    const evt101 = (await db.query(`SELECT * FROM public.crm_event_outbox WHERE idempotency_key = 'evt_101'`)).rows[0];
    const evt102 = (await db.query(`SELECT * FROM public.crm_event_outbox WHERE idempotency_key = 'evt_102'`)).rows[0];

    await OutboxWorkerService.processClaimedEvent(adapter, evt101);
    await OutboxWorkerService.processClaimedEvent(adapter, evt101); // idempotent replay!
    await OutboxWorkerService.processClaimedEvent(adapter, evt102); // PHONE lead -> SKIPPED for IG rule, mandatory primary task still created!

    const execs = (await db.query(`SELECT event_key, status, error_message FROM public.crm_automation_executions ORDER BY id`)).rows;
    expect(execs).toEqual([
      { event_key: 'evt_101', status: 'EXECUTED', error_message: null },
      { event_key: 'evt_102', status: 'SKIPPED', error_message: 'SOURCE_MISMATCH' }
    ]);
    // 101 has 2 tasks (mandatory + rule), 102 has 1 task (mandatory only) = 3 tasks total (0 duplicates!)
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(3);

    // 1h. Editing an enabled rule resets is_enabled to false and bumps version
    const editRes = await request(app).put(`/api/automation/crm-rules/${rule.id}`).send({
      name: 'IG Follow-up Updated',
      project_id: 10,
      source_code: 'INSTAGRAM',
      event_type: 'LEAD_CREATED',
      conditions_json: { stage: 'NEW' },
      action_type: 'IN_APP_NOTIFICATION',
      action_params_json: { title: 'Уведомление' },
      expected_version: 2
    });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.requiresReEnable).toBe(true);
    expect(editRes.body.data.rule.is_enabled).toBe(false);
    expect(editRes.body.data.rule.version).toBe(3);
  });
});
