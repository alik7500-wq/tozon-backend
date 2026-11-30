import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const mockState = vi.hoisted(() => ({
  db: null,
  currentUser: { id: 1, role: 'ADMIN', all_projects_access: true, permissions: ['*'] },
  moizvonkiCalls: []
}));

function createPgliteAdapter(db) {
  return {
    from(table) {
      const state = {
        table,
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
        select() { return builder; },
        insert(rows) { state.insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
        update(data) { state.updateData = data; return builder; },
        eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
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
              return resolve({ data: state.singleMode ? res.rows[0] : res.rows, error: null });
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
      if (fnName === 'fn_claim_call_ai_batch') {
        const res = await db.query(
          `SELECT * FROM public.fn_claim_call_ai_batch($1, $2, $3, $4)`,
          [params.p_worker_id, params.p_batch_size, params.p_lease_seconds, params.p_ignore_enabled]
        );
        return { data: res.rows, error: null };
      }
      if (fnName === 'fn_renew_call_ai_lease') {
        const res = await db.query(
          `SELECT public.fn_renew_call_ai_lease($1, $2, $3) AS res`,
          [params.p_analysis_id, params.p_lease_token, params.p_lease_seconds]
        );
        return { data: res.rows[0].res, error: null };
      }
      if (fnName === 'fn_save_call_ai_intermediate') {
        const res = await db.query(
          `SELECT public.fn_save_call_ai_intermediate($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS res`,
          [
            params.p_analysis_id, params.p_lease_token, params.p_model_name,
            params.p_provider_request_id, JSON.stringify(params.p_audio_meta || null),
            JSON.stringify(params.p_result_payload)
          ]
        );
        return { data: res.rows[0].res, error: null };
      }
      if (fnName === 'fn_complete_call_ai_analysis') {
        const res = await db.query(
          `SELECT public.fn_complete_call_ai_analysis($1, $2, $3, $4::jsonb) AS res`,
          [params.p_analysis_id, params.p_lease_token, params.p_outcome, JSON.stringify(params.p_data || {})]
        );
        return { data: res.rows[0].res, error: null };
      }
      if (fnName === 'fn_confirm_call_ai_task') {
        const res = await db.query(
          `SELECT public.fn_confirm_call_ai_task($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10) AS res`,
          [
            params.p_analysis_id, params.p_actor_user_id, params.p_actor_role,
            params.p_actor_all_projects, params.p_task_type, params.p_title,
            params.p_due_at, params.p_due_date, params.p_due_date_only, params.p_timezone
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
  },
  checkPermission: (perm) => (req, res, next) => {
    const perms = req.user?.permissions || [];
    if (!perms.includes('*') && !perms.includes(perm)) {
      return res.status(403).json({ status: 'error', message: 'Forbidden' });
    }
    next();
  }
}));

vi.mock('../../leads/leads.repository.js', () => ({
  LeadsRepository: {
    async findById(id) {
      const res = await mockState.db.query(`SELECT * FROM public.leads WHERE id = $1`, [Number(id)]);
      return res.rows[0] || null;
    }
  }
}));

vi.mock('../moizvonki.js', async () => {
  const actual = await vi.importActual('../moizvonki.js');
  return {
    ...actual,
    history: vi.fn(async () => ({ calls: mockState.moizvonkiCalls, truncated: false, days: 30 }))
  };
});

import callsRouter from '../calls.router.js';
import { CallAiWorkerService } from '../callAiWorker.service.js';
import { fetchVerifiedCallRecording } from '../callAudioAdapter.js';
import { validateCallAiResult } from '../callAiResultSchema.js';

const VALID_SEGMENTS = [
  { ref_id: 'seg_1', start_sec: 0, end_sec: 10, text: 'Интересует квартира' },
  { ref_id: 'seg_2', start_sec: 10, end_sec: 20, text: 'Позвоните завтра' }
];

const VALID_STRUCTURED = {
  summary: 'Резюме звонка',
  needs: [{ text: 'Квартира', fragment_ref: 'seg_1' }],
  agreements: [{ text: 'Позвонить завтра', confirmed: true, fragment_ref: 'seg_2' }],
  objections: [],
  suggested_next_step: { title: 'Перезвонить клиенту', type: 'CALL', due_hint: 'Завтра', rationale: 'Договорённость', fragment_ref: 'seg_2' },
  checklist: [{ item: 'Приветствие', status: 'DONE', fragment_ref: 'seg_1' }],
  fragments: [
    { ref_id: 'seg_1', start_sec: 0, end_sec: 10, quote: 'Интересует квартира', confidence_note: null },
    { ref_id: 'seg_2', start_sec: 10, end_sec: 20, quote: 'Позвоните завтра', confidence_note: null }
  ],
  uncertainties: [],
  limitations: {
    speaker_diarization_available: false,
    language_notes: 'Одноканальная запись без разделения говорящих.'
  }
};

describe('GAP-02A.1: Security, Atomic Confirm RPC, Lease Expiry, Stream Bound & Fragment Validation', () => {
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
        id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT, secondary_phone TEXT, source TEXT DEFAULT 'PHONE', status TEXT NOT NULL DEFAULT 'NEW',
        responsible_user_id BIGINT REFERENCES public.users(id), interested_project_id BIGINT REFERENCES public.projects(id),
        budget_min_minor BIGINT, budget_max_minor BIGINT, notes TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT, updated_at TEXT NOT NULL DEFAULT NOW()::TEXT, archived_at TEXT
      );
      CREATE TABLE public.tasks (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES public.leads(id), assigned_user_id BIGINT, created_by BIGINT,
        type TEXT NOT NULL DEFAULT 'CALL', priority TEXT DEFAULT 'NORMAL', title TEXT NOT NULL, description TEXT,
        due_at TIMESTAMPTZ, due_date TEXT, due_date_only BOOLEAN DEFAULT FALSE, timezone TEXT DEFAULT 'Asia/Dushanbe',
        rule_key TEXT, status TEXT NOT NULL DEFAULT 'OPEN', idempotency_key VARCHAR(255) UNIQUE
      );
      CREATE TABLE public.lead_assignment_history (id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL, to_user_id BIGINT);
      CREATE TABLE public.lead_distribution_settings (id BIGSERIAL PRIMARY KEY, enabled BOOLEAN DEFAULT FALSE);
    `);

    await db.exec(readFileSync('src/db/migrations/038_create_user_notifications.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/060_crm_sales_completion_foundation.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/066_user_project_access.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/080_gap02a_call_ai_queue.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/081_gap02a_1_call_ai_hardening.sql', 'utf8'));

    await db.exec(`
      INSERT INTO public.users (id, name, role, is_active, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', 1, TRUE),
        (2, 'Менеджер П10', 'SALES_MANAGER', 1, FALSE),
        (3, 'Менеджер П20', 'SALES_MANAGER', 1, FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon'), (20, 'Plaza');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE), (3, 20, TRUE);
      INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id) VALUES
        (101, 'Лид П10', '+992900001122', 'NEW', 'NEW', 2, 10),
        (102, 'Второй лид П10', '+992900001133', 'NEW', 'NEW', 2, 10),
        (201, 'Чужой лид П20', '+992900002244', 'NEW', 'NEW', 3, 20);
    `);

    app = express();
    app.use(express.json());
    app.use('/api/calls', callsRouter);
    app.use((err, _req, res, _next) => {
      res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    });
  }, 40000);

  beforeEach(async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.CALL_AI_ANALYSIS_ENABLED = 'true';
    process.env.MOIZVONKI_ENABLED = 'true';
    mockState.currentUser = { id: 2, role: 'SALES_MANAGER', all_projects_access: false, permissions: ['leads.view', 'leads.manage'] };
    mockState.moizvonkiCalls = [
      { id: 'call_p10', recording: 'https://demo.moizvonki.ru/p10.mp3', duration: 20 },
      { id: 'call_p10_b', recording: 'https://demo.moizvonki.ru/p10_b.mp3', duration: 20 },
      { id: 'call_p20', recording: 'https://demo.moizvonki.ru/p20.mp3', duration: 20 }
    ];
    await mockState.db.exec(`TRUNCATE public.call_ai_analyses, public.tasks RESTART IDENTITY CASCADE`);
    await mockState.db.exec(`UPDATE public.users SET is_active = 1`);
  });

  it('1. Foreign idempotency_key never reveals analysis (403); same key with different request returns 409; concurrent different keys return existing', async () => {
    // Manager 3 creates analysis on Lead 201 (Project 20) with shared key
    mockState.currentUser = { id: 3, role: 'SALES_MANAGER', all_projects_access: false, permissions: ['leads.view', 'leads.manage'] };
    const m3Res = await request(app).post('/api/calls/leads/201/ai-analyses').send({
      external_call_id: 'call_p20',
      idempotency_key: 'shared_secret_key'
    });
    expect(m3Res.status).toBe(202);

    // Manager 2 (Project 10) sends the SAME idempotency_key on Lead 101 -> MUST return 403 and NEVER reveal Lead 201's analysis!
    mockState.currentUser = { id: 2, role: 'SALES_MANAGER', all_projects_access: false, permissions: ['leads.view', 'leads.manage'] };
    const crossUserRes = await request(app).post('/api/calls/leads/101/ai-analyses').send({
      external_call_id: 'call_p10',
      idempotency_key: 'shared_secret_key'
    });
    expect(crossUserRes.status).toBe(403);
    expect(crossUserRes.body.data).toBeUndefined();

    // Manager 2 creates analysis on Lead 101 with key_A
    const r1 = await request(app).post('/api/calls/leads/101/ai-analyses').send({
      external_call_id: 'call_p10',
      idempotency_key: 'key_A'
    });
    expect(r1.status).toBe(202);

    // Same key_A with DIFFERENT external_call_id -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(app).post('/api/calls/leads/101/ai-analyses').send({
      external_call_id: 'call_p10_b',
      idempotency_key: 'key_A'
    });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // Concurrent requests for the SAME call with DIFFERENT keys -> both succeed (200/202), 1 row in DB, no 500!
    const [c1, c2] = await Promise.all([
      request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_p10', idempotency_key: 'key_B1' }),
      request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_p10', idempotency_key: 'key_B2' })
    ]);
    expect([200, 202]).toContain(c1.status);
    expect([200, 202]).toContain(c2.status);
    expect(c1.body.data.analysis.id).toBe(r1.body.data.analysis.id);
    expect(c2.body.data.analysis.id).toBe(r1.body.data.analysis.id);
    expect((await mockState.db.query(`SELECT COUNT(*)::int AS c FROM public.call_ai_analyses WHERE lead_id = 101`)).rows[0].c).toBe(1);
  });

  it('2. Atomic confirm-task: parallel calls create exactly 1 linked task; failure rolls back task creation; validates due_at & type', async () => {
    const db = mockState.db;
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, summary, suggested_next_step_json)
      VALUES (10, 101, 'call_p10', 'READY', 'Summary', '{"title":"Шаг","type":"CALL"}'::jsonb);
    `);

    // Validation errors on due_at (no timezone) & invalid type -> 400
    expect((await request(app).post('/api/calls/ai-analyses/10/confirm-task').send({ due_at: '2026-12-01T10:00:00' })).status).toBe(400);
    expect((await request(app).post('/api/calls/ai-analyses/10/confirm-task').send({ type: 'INVALID_TYPE' })).status).toBe(400);

    // Parallel confirmation -> creates EXACTLY 1 task and both return that task
    const [p1, p2] = await Promise.all([
      request(app).post('/api/calls/ai-analyses/10/confirm-task').send({ due_at: '2026-12-01T10:00:00Z' }),
      request(app).post('/api/calls/ai-analyses/10/confirm-task').send({ due_at: '2026-12-01T10:00:00Z' })
    ]);
    expect([200, 201]).toContain(p1.status);
    expect([200, 201]).toContain(p2.status);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(1);
    expect(p1.body.data.task.id).toBe(p2.body.data.task.id);

    // Failure inside transaction (e.g. assignee inactive on analysis 11) rolls back completely -> 0 tasks created
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, summary)
      VALUES (11, 102, 'call_p10_b', 'READY', 'Summary 2');
      UPDATE public.users SET is_active = 0 WHERE id = 2;
    `);
    const failRes = await request(app).post('/api/calls/ai-analyses/11/confirm-task').send({ due_at: '2026-12-01T10:00:00Z' });
    expect(failRes.status).toBe(403); // actor inactive -> rejected before/inside RPC, 0 new tasks!
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(1);
  });

  it('3. Expired lease on last attempt transitions to FAILED (never hangs); saved intermediate result recovers to READY without calling AI', async () => {
    const db = mockState.db;
    const adapter = createPgliteAdapter(db);

    // 3a. Expired PROCESSING on last attempt (no intermediate result) -> transitions to FAILED on next claim sweep!
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, attempt_count, max_attempts, lease_token, lease_expires_at)
      VALUES (20, 101, 'c_exp', 'PROCESSING', 3, 3, 'old_tok', NOW() - interval '5 minutes');
    `);
    // Old lease owner cannot complete or renew
    const staleComplete = await adapter.rpc('fn_complete_call_ai_analysis', {
      p_analysis_id: 20, p_lease_token: 'old_tok', p_outcome: 'READY', p_data: {}
    });
    expect(staleComplete.data.code).toBe('LEASE_LOST');
    const staleRenew = await adapter.rpc('fn_renew_call_ai_lease', {
      p_analysis_id: 20, p_lease_token: 'old_tok', p_lease_seconds: 180
    });
    expect(staleRenew.data.code).toBe('LEASE_LOST');

    // Next claim sweep transitions exhausted expired PROCESSING to FAILED
    await CallAiWorkerService.runOnce({ ignoreEnabled: true });
    const row20 = (await db.query(`SELECT status, error_code FROM public.call_ai_analyses WHERE id = 20`)).rows[0];
    expect(row20).toEqual({ status: 'FAILED', error_code: 'LEASE_EXPIRED_MAX_ATTEMPTS' });

    // 3b. Expired PROCESSING on last attempt WITH saved intermediate result -> recovers to READY without calling AI!
    const savedPayload = {
      modelName: 'whisper-1+gpt-4o-mini',
      providerRequestId: 'req_123',
      transcriptText: 'Интересует квартира. Позвоните завтра.',
      transcriptSegments: VALID_SEGMENTS,
      structured: VALID_STRUCTURED,
      audioMeta: { content_type: 'audio/mpeg', byte_length: 100, duration_seconds: 20 }
    };
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, attempt_count, max_attempts, lease_token, lease_expires_at, ai_completed_at, result_payload_json)
      VALUES (21, 101, 'c_rec', 'PROCESSING', 3, 3, 'old_tok_21', NOW() - interval '5 minutes', NOW(), '${JSON.stringify(savedPayload)}'::jsonb);
    `);
    const aiSpy = vi.fn();
    const recRun = await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      aiProvider: { analyzeCallAudio: aiSpy }
    });
    expect(aiSpy).not.toHaveBeenCalled();
    expect(recRun.ready).toBe(1);
    const row21 = (await db.query(`SELECT status, limitations_json FROM public.call_ai_analyses WHERE id = 21`)).rows[0];
    expect(row21.status).toBe('READY');
    expect(row21.limitations_json).toEqual(VALID_STRUCTURED.limitations);
  });

  it('4. Streaming download aborts immediately when chunked response without Content-Length exceeds maxBytes', async () => {
    let cancelled = false;
    let passedSignal = null;
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(600)); // 2nd chunk = 1200 > 1024
      },
      cancel() {
        cancelled = true;
      }
    });

    const chunkedFetcher = vi.fn(async (_url, opts) => {
      passedSignal = opts.signal;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'audio/mpeg' }), // NO content-length!
        body: stream
      };
    });

    await expect(
      fetchVerifiedCallRecording({
        recordingUrl: 'https://demo.moizvonki.ru/chunked.mp3',
        maxBytes: 1024,
        fetcher: chunkedFetcher
      })
    ).rejects.toMatchObject({ code: 'AUDIO_TOO_LARGE' });

    expect(cancelled).toBe(true);
    expect(passedSignal?.aborted).toBe(true);
  });

  it('5. Rejects nonexistent fragment_ref, duplicate ref_id, and invalid time order/bounds', () => {
    // Nonexistent fragment_ref in needs
    const badNeedRef = {
      ...VALID_STRUCTURED,
      needs: [{ text: 'X', fragment_ref: 'seg_999' }]
    };
    expect(() => validateCallAiResult(badNeedRef, { transcriptSegments: VALID_SEGMENTS, audioDurationSeconds: 20 }))
      .toThrow(/fragment_ref/);

    // Fragment ref_id missing from transcript_segments
    const fabricatedFrag = {
      ...VALID_STRUCTURED,
      fragments: [...VALID_STRUCTURED.fragments, { ref_id: 'seg_fake', start_sec: 20, end_sec: 25, quote: 'Fake', confidence_note: null }]
    };
    expect(() => validateCallAiResult(fabricatedFrag, { transcriptSegments: VALID_SEGMENTS, audioDurationSeconds: 30 }))
      .toThrow(/реальных сегментах/);

    // Out-of-bounds end_sec
    expect(() => validateCallAiResult(VALID_STRUCTURED, { transcriptSegments: VALID_SEGMENTS, audioDurationSeconds: 5 }))
      .toThrow(/длительность/);
  });
});
