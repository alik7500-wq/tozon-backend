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
      const state = {
        table,
        cols: '*',
        selectOpts: {},
        filters: [],
        inFilters: [],
        isNullCols: [],
        orderCol: null,
        orderAsc: true,
        limitVal: null,
        singleMode: null,
        insertRows: null,
        updateData: null
      };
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

describe('GAP-03.1: Preview/Worker Parity, Strict Toggle/Validation, Pagination & SLA Timing', () => {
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
      INSERT INTO public.users (id, name, role, is_active, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', 1, TRUE),
        (2, 'Активный с доступом', 'SALES_MANAGER', 1, FALSE),
        (3, 'Неактивный', 'SALES_MANAGER', 0, TRUE),
        (4, 'Без доступа к П10', 'SALES_MANAGER', 1, FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon'), (20, 'Plaza');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE);

      -- 5 leads in project 10 covering every availability edge case:
      -- 101: ready (active user 2 with project 10 access)
      -- 102: NO_RESPONSIBLE_USER
      -- 103: USER_INACTIVE (user 3)
      -- 104: PROJECT_ACCESS_DENIED (user 4)
      -- 105: LEAD_CLOSED_OR_SIGNED (active user 2, but SIGNED deal!)
      INSERT INTO public.leads (id, full_name, source, source_code, status, stage, responsible_user_id, interested_project_id, created_at) VALUES
        (101, 'Ready Lead', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 2, 10, '2026-12-01T05:00:00Z'),
        (102, 'No Resp Lead', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', NULL, 10, '2026-12-01T05:00:00Z'),
        (103, 'Inactive User Lead', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 3, 10, '2026-12-01T05:00:00Z'),
        (104, 'No Access Lead', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 4, 10, '2026-12-01T05:00:00Z'),
        (105, 'Signed Deal Lead', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 2, 10, '2026-12-01T05:00:00Z');
      INSERT INTO public.deals (lead_id, status) VALUES (105, 'SIGNED');
    `);

    app = express();
    app.use(express.json());
    app.use('/api/automation', automationRouter);
  }, 40000);

  it('1. Rejects unknown top-level fields, invalid condition enums/combinations, non-integer numbers, and naive dates; normalizes case', async () => {
    mockState.currentUser = { id: 1, role: 'ADMIN', all_projects_access: true };

    // Unknown top-level field
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', unexpected_field: 123
    })).status).toBe(400);

    // Invalid stage, channel, outcome, comm_event_type
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', conditions_json: { stage: 'BOGUS_STAGE' }
    })).status).toBe(400);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'COMMUNICATION_LOGGED', action_type: 'CREATE_TASK', conditions_json: { channel: 'TIKTOK' }
    })).status).toBe(400);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'COMMUNICATION_LOGGED', action_type: 'CREATE_TASK', conditions_json: { outcome: 'MAGIC' }
    })).status).toBe(400);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'COMMUNICATION_LOGGED', action_type: 'CREATE_TASK', conditions_json: { comm_event_type: 'PING' }
    })).status).toBe(400);

    // Communication-only condition on LEAD_CREATED
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', conditions_json: { channel: 'CALL' }
    })).status).toBe(400);

    // Non-integer numbers
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', conditions_json: { min_budget_minor: 100.5 }
    })).status).toBe(400);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', action_params_json: { sla_minutes: 15.5 }
    })).status).toBe(400);

    // Naive due_at (no timezone) & invalid date
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', action_params_json: { due_at: '2026-12-01T10:00:00' }
    })).status).toBe(400);
    expect((await request(app).post('/api/automation/crm-rules').send({
      name: 'R', event_type: 'LEAD_CREATED', action_type: 'CREATE_TASK', action_params_json: { due_at: 'not-a-date' }
    })).status).toBe(400);

    // Valid rule normalizes lowercase task_type & priority before save
    const okRes = await request(app).post('/api/automation/crm-rules').send({
      name: 'Normalized Rule',
      project_id: 10,
      source_code: 'instagram',
      event_type: 'LEAD_CREATED',
      conditions_json: { stage: 'new', min_budget_minor: 0 },
      action_type: 'CREATE_TASK',
      action_params_json: { task_type: 'meeting', priority: 'high', sla_minutes: 30 }
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.data.rule.action_params_json.task_type).toBe('MEETING');
    expect(okRes.body.data.rule.action_params_json.priority).toBe('HIGH');
    expect(okRes.body.data.rule.source_code).toBe('INSTAGRAM');
    expect(okRes.body.data.rule.conditions_json.stage).toBe('NEW');
  });

  it('2. Strict toggle validation (no implicit flip), replay 409, and preview matches outbox execution & SKIPPED reasons', async () => {
    const db = mockState.db;
    const ruleRes = await request(app).post('/api/automation/crm-rules').send({
      name: 'Parity Rule',
      project_id: 10,
      source_code: 'INSTAGRAM',
      event_type: 'LEAD_CREATED',
      conditions_json: { stage: 'NEW' },
      action_type: 'CREATE_TASK',
      action_params_json: { sla_minutes: 30, title: 'Parity Call' }
    });
    const rule = ruleRes.body.data.rule;

    // Missing/bad toggle fields -> 400 and never flips
    expect((await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ expected_version: 1 })).status).toBe(400);
    expect((await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: 'true', expected_version: 1 })).status).toBe(400);
    expect((await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true })).status).toBe(400);
    expect((await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 0 })).status).toBe(400);
    expect((await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 1.5 })).status).toBe(400);

    // Preview BEFORE enabling -> exact parity on 5 leads (1 ready, 4 unavailable with exact reasons)
    const prevRes = await request(app).post(`/api/automation/crm-rules/${rule.id}/preview`).send({});
    expect(prevRes.status).toBe(200);
    expect(prevRes.body.data.mode).toBe('FULL');
    expect(prevRes.body.data.truncated).toBe(false);
    expect(prevRes.body.data.total).toBe(5);
    expect(prevRes.body.data.evaluated).toBe(5);
    expect(prevRes.body.data.estimatedAffectedCount).toBe(1);
    expect(prevRes.body.data.skipReasons).toEqual({
      NO_RESPONSIBLE_USER: 1,
      USER_INACTIVE: 1,
      PROJECT_ACCESS_DENIED: 1,
      LEAD_CLOSED_OR_SIGNED: 1
    });

    // Valid toggle -> 200 (v2, enabled)
    const tog1 = await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 1 });
    expect(tog1.status).toBe(200);
    expect(tog1.body.data.rule.is_enabled).toBe(true);
    expect(tog1.body.data.rule.version).toBe(2);

    // Exact replay of toggle -> 409 VERSION_CONFLICT, does NOT flip back to false!
    const togReplay = await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 1 });
    expect(togReplay.status).toBe(409);
    const checkRule = (await db.query(`SELECT is_enabled, version FROM public.crm_automation_rules WHERE id = $1`, [rule.id])).rows[0];
    expect(checkRule).toEqual({ is_enabled: true, version: 2 });

    // Disable Normalized Rule so only Parity Rule runs in outbox
    // (Normalized Rule was never enabled anyway!)

    // Run OutboxWorkerService on all 5 leads (delayed event created_at = 2026-12-01T05:00:00Z = 10:00 Asia/Dushanbe)
    const adapter = createPgliteAdapter(db);
    await db.exec(`
      INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, lease_token, lease_expires_at, locked_by, created_at)
      VALUES
        ('LEAD_CREATED', 'lead', '101', 'p_101', '{"lead_id":101,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_101', NOW() + interval '5 minutes', 'w', '2026-12-01T05:00:00Z'),
        ('LEAD_CREATED', 'lead', '102', 'p_102', '{"lead_id":102,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_102', NOW() + interval '5 minutes', 'w', '2026-12-01T05:00:00Z'),
        ('LEAD_CREATED', 'lead', '103', 'p_103', '{"lead_id":103,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_103', NOW() + interval '5 minutes', 'w', '2026-12-01T05:00:00Z'),
        ('LEAD_CREATED', 'lead', '104', 'p_104', '{"lead_id":104,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_104', NOW() + interval '5 minutes', 'w', '2026-12-01T05:00:00Z'),
        ('LEAD_CREATED', 'lead', '105', 'p_105', '{"lead_id":105,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_105', NOW() + interval '5 minutes', 'w', '2026-12-01T05:00:00Z');
    `);
    const evts = (await db.query(`SELECT * FROM public.crm_event_outbox WHERE idempotency_key LIKE 'p_%' ORDER BY id`)).rows;
    for (const ev of evts) {
      await OutboxWorkerService.processClaimedEvent(adapter, ev);
    }
    // Replay lead 101 -> idempotent, same due_at!
    await OutboxWorkerService.processClaimedEvent(adapter, evts[0]);

    const execs = (await db.query(`SELECT event_key, status, error_message FROM public.crm_automation_executions WHERE rule_id = $1 ORDER BY id`, [rule.id])).rows;
    expect(execs).toEqual([
      { event_key: 'p_101', status: 'EXECUTED', error_message: null },
      { event_key: 'p_102', status: 'SKIPPED', error_message: 'NO_RESPONSIBLE_USER' },
      { event_key: 'p_103', status: 'SKIPPED', error_message: 'USER_INACTIVE' },
      { event_key: 'p_104', status: 'SKIPPED', error_message: 'PROJECT_ACCESS_DENIED' },
      { event_key: 'p_105', status: 'SKIPPED', error_message: 'LEAD_CLOSED_OR_SIGNED' }
    ]);

    // Task for 101 has deterministic due_at = 2026-12-01T05:30:00.000Z (10:30 Dushanbe, NOT shifted to current wall-clock!)
    const ruleTask = (await db.query(`SELECT due_at, due_date FROM public.tasks WHERE idempotency_key = $1`, [`p_101:RULE_${rule.id}`])).rows[0];
    expect(new Date(ruleTask.due_at).toISOString()).toBe('2026-12-01T05:30:00.000Z');
    expect(ruleTask.due_date).toBe('2026-12-01');
  });

  it('3. Explicit due_at is preserved without shifting and due_date is computed in Asia/Dushanbe', async () => {
    const db = mockState.db;
    // Disable previous rule
    await db.exec(`UPDATE public.crm_automation_rules SET is_enabled = FALSE`);

    const ruleRes = await request(app).post('/api/automation/crm-rules').send({
      name: 'Exact DueAt Rule',
      project_id: 10,
      event_type: 'LEAD_CREATED',
      action_type: 'CREATE_TASK',
      // 2026-12-01T19:30:00Z is 2026-12-02 00:30 in Asia/Dushanbe!
      action_params_json: { due_at: '2026-12-01T19:30:00Z', title: 'Exact Time Task' }
    });
    expect(ruleRes.status).toBe(201);
    const rule = ruleRes.body.data.rule;
    await request(app).patch(`/api/automation/crm-rules/${rule.id}/toggle`).send({ is_enabled: true, expected_version: 1 });

    await db.exec(`
      INSERT INTO public.crm_event_outbox (event_type, aggregate_type, aggregate_id, idempotency_key, payload_json, status, lease_token, lease_expires_at, locked_by)
      VALUES ('LEAD_CREATED', 'lead', '101', 'exact_101', '{"lead_id":101,"actor_user_id":1}'::jsonb, 'PROCESSING', 'lt_exact', NOW() + interval '5 minutes', 'w');
    `);
    const evt = (await db.query(`SELECT * FROM public.crm_event_outbox WHERE idempotency_key = 'exact_101'`)).rows[0];
    await OutboxWorkerService.processClaimedEvent(createPgliteAdapter(db), evt);

    const task = (await db.query(`SELECT due_at, due_date FROM public.tasks WHERE idempotency_key = $1`, [`exact_101:RULE_${rule.id}`])).rows[0];
    expect(new Date(task.due_at).toISOString()).toBe('2026-12-01T19:30:00.000Z');
    expect(task.due_date).toBe('2026-12-02');
  });

  it('4. Preview paginates >200 leads in FULL mode and exposes explicit SAMPLE mode with warning when truncated', async () => {
    const db = mockState.db;
    // Insert 210 more leads in project 10 (total 215 leads in project 10)
    const values = [];
    for (let i = 200; i < 410; i++) {
      values.push(`(${i}, 'Bulk ${i}', 'INSTAGRAM', 'INSTAGRAM', 'NEW', 'NEW', 2, 10)`);
    }
    await db.exec(`INSERT INTO public.leads (id, full_name, source, source_code, status, stage, responsible_user_id, interested_project_id) VALUES ${values.join(',')}`);

    const ruleRes = await request(app).post('/api/automation/crm-rules').send({
      name: 'Bulk Preview Rule',
      project_id: 10,
      event_type: 'LEAD_CREATED',
      action_type: 'CREATE_TASK',
      action_params_json: { sla_minutes: 15 }
    });
    const rule = ruleRes.body.data.rule;

    // Full pagination (>200 leads!)
    const fullPrev = await request(app).post(`/api/automation/crm-rules/${rule.id}/preview`).send({});
    expect(fullPrev.status).toBe(200);
    expect(fullPrev.body.data.mode).toBe('FULL');
    expect(fullPrev.body.data.truncated).toBe(false);
    expect(fullPrev.body.data.total).toBe(215);
    expect(fullPrev.body.data.evaluated).toBe(215);
    expect(fullPrev.body.data.estimatedAffectedCount).toBe(211); // 210 bulk + lead 101

    // Bounded SAMPLE mode (maxLeads: 200) -> truncated: true, estimatedAffectedCount: null, explicit warning
    const samplePrev = await request(app).post(`/api/automation/crm-rules/${rule.id}/preview`).send({ maxLeads: 200 });
    expect(samplePrev.status).toBe(200);
    expect(samplePrev.body.data.mode).toBe('SAMPLE');
    expect(samplePrev.body.data.truncated).toBe(true);
    expect(samplePrev.body.data.total).toBe(215);
    expect(samplePrev.body.data.evaluated).toBe(200);
    expect(samplePrev.body.data.estimatedAffectedCount).toBeNull();
    expect(samplePrev.body.data.matchedInSample).toBe(196);
    expect(samplePrev.body.data.warning).toContain('SAMPLE');
  });
});
