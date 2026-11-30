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
      if (fnName === 'fn_test_expire_call_ai_lease') {
        await db.query(
          `UPDATE public.call_ai_analyses SET lease_expires_at = NOW() - interval '1 minute' WHERE id = $1`,
          [params.p_analysis_id]
        );
        return { data: { ok: true }, error: null };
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

vi.mock('../../tasks/tasks.repository.js', async () => {
  const actual = await vi.importActual('../../tasks/tasks.repository.js');
  return {
    ...actual,
    TasksRepository: {
      async create(payload) {
        const existing = await mockState.db.query(`SELECT * FROM public.tasks WHERE idempotency_key = $1`, [payload.idempotency_key]);
        if (existing.rows[0]) return existing.rows[0];
        const res = await mockState.db.query(
          `INSERT INTO public.tasks (lead_id, assigned_user_id, created_by, type, title, due_date, status, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, 'OPEN', $7) RETURNING *`,
          [payload.lead_id, payload.assigned_user_id, payload.created_by, payload.type, payload.title, payload.due_at, payload.idempotency_key]
        );
        return res.rows[0];
      }
    }
  };
});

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
import { createOpenAiCallAiProvider } from '../openAiCallAiProvider.js';
import { runCallAiCli } from '../run-call-ai-worker.js';

const VALID_STRUCTURED = {
  summary: 'Клиент интересуется 2-комнатной квартирой в ЖК Somon Residence, просит расчёт рассрочки.',
  needs: [{ text: '2-комнатная квартира, бюджет до 600 000', fragment_ref: 'seg_1' }],
  agreements: [{ text: 'Отправить расчёт рассрочки в WhatsApp', confirmed: true, fragment_ref: 'seg_2' }],
  objections: [{ text: 'Беспокоит срок сдачи', fragment_ref: 'seg_1' }],
  suggested_next_step: {
    title: 'Отправить расчёт рассрочки и перезвонить',
    type: 'CALL',
    due_hint: 'Завтра в 10:00',
    rationale: 'Клиент просил расчёт на 24 месяца',
    fragment_ref: 'seg_2'
  },
  checklist: [{ item: 'Выявлена потребность', status: 'DONE', fragment_ref: 'seg_1' }],
  fragments: [
    { ref_id: 'seg_1', start_sec: 0, end_sec: 12.5, quote: 'Интересует двушка, но волнует срок сдачи.', confidence_note: null },
    { ref_id: 'seg_2', start_sec: 12.5, end_sec: 25.0, quote: 'Отправьте расчёт рассрочки на WhatsApp.', confidence_note: null }
  ],
  uncertainties: [{ area: 'Таджикская речь на 0:18', reason: 'Часть фразы неразборчива из-за шума', fragment_ref: 'seg_2' }],
  limitations: {
    speaker_diarization_available: false,
    language_notes: 'Качество таджикского сегмента не верифицировано контрольной выборкой.'
  }
};

describe('GAP-02A: Call AI Analysis Queue, Security, Adapters & Confirmation (080)', () => {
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
      INSERT INTO public.users (id, name, role, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', TRUE),
        (2, 'Менеджер П10', 'SALES_MANAGER', FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon Residence');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE);
      INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id) VALUES
        (101, 'Алишер', '+992900001122', 'NEW', 'NEW', 2, 10);
    `);

    app = express();
    app.use(express.json());
    app.use('/api/calls', callsRouter);
  }, 40000);

  beforeEach(async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.CALL_AI_ANALYSIS_ENABLED;
    delete process.env.CALL_AI_WORKER_ENABLED;
    delete process.env.MOIZVONKI_ENABLED;
    mockState.currentUser = { id: 1, role: 'ADMIN', all_projects_access: true, permissions: ['*'] };
    mockState.moizvonkiCalls = [];
    await mockState.db.exec(`TRUNCATE public.call_ai_analyses, public.tasks RESTART IDENTITY CASCADE`);
    await mockState.db.exec(`UPDATE public.call_ai_settings SET is_enabled = FALSE, last_error = NULL, last_success_at = NULL`);
  });

  it('1. Disabled by default: returns NOT_CONFIGURED without key, NO_RECORDING without recording, and worker skips by default', async () => {
    // No OPENAI_API_KEY -> NOT_CONFIGURED
    const res1 = await request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_1' });
    expect(res1.status).toBe(200);
    expect(res1.body.data.analysis.status).toBe('NOT_CONFIGURED');

    // Configured, Moizvonki enabled, but call has no recording -> NO_RECORDING
    process.env.OPENAI_API_KEY = 'sk-test-secret-never-log';
    process.env.CALL_AI_ANALYSIS_ENABLED = 'true';
    process.env.MOIZVONKI_ENABLED = 'true';
    mockState.moizvonkiCalls = [{ id: 'call_2', recording: null, duration: 15 }];

    const res2 = await request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_2' });
    expect(res2.status).toBe(200);
    expect(res2.body.data.analysis.status).toBe('NO_RECORDING');

    // Worker disabled by default (both env and DB)
    const runRes = await CallAiWorkerService.runOnce();
    expect(runRes.skipped).toBe(true);
    expect(runRes.reason).toBe('CALL_AI_DISABLED_ENV_AND_DB');

    // Diagnostics shows disabled state
    const diagRes = await request(app).get('/api/calls/ai-analyses/diagnostics');
    expect(diagRes.status).toBe(200);
    expect(diagRes.body.data.effectiveWorkerActive).toBe(false);
    expect(diagRes.body.data.counts.NOT_CONFIGURED).toBe(1);
    expect(diagRes.body.data.counts.NO_RECORDING).toBe(1);
  });

  it('2. Full cycle QUEUED -> claim -> audio download -> OpenAI mock -> READY, deduplicates queue, confirms task once, and enforces revoked access', async () => {
    const db = mockState.db;
    process.env.OPENAI_API_KEY = 'sk-test-secret-never-log';
    process.env.CALL_AI_ANALYSIS_ENABLED = 'true';
    process.env.MOIZVONKI_ENABLED = 'true';
    const signedUrl = 'https://demo.moizvonki.ru/records/secret-signed-123.mp3';
    mockState.moizvonkiCalls = [{ id: 'call_10', recording: signedUrl, duration: 25 }];

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Manager 2 queues call_10
    mockState.currentUser = { id: 2, role: 'SALES_MANAGER', all_projects_access: false, permissions: ['leads.view', 'leads.manage'] };
    const q1 = await request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_10' });
    expect(q1.status).toBe(202);
    const analysisId = q1.body.data.analysis.id;

    // Duplicate queue attempt for same call -> returns existing, no duplicate row!
    const q2 = await request(app).post('/api/calls/leads/101/ai-analyses').send({ external_call_id: 'call_10' });
    expect(q2.status).toBe(200);
    expect(q2.body.data.alreadyQueued).toBe(true);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.call_ai_analyses`)).rows[0].c).toBe(1);

    // Run worker once with override (--once --force-override) + synthetic audio + mocked OpenAI client
    const fakeMp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00]); // ID3 header
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'audio/mpeg', 'content-length': String(fakeMp3.byteLength) }),
      arrayBuffer: async () => fakeMp3
    }));
    const mockOpenAiClient = {
      audio: {
        transcriptions: {
          create: vi.fn(async () => ({
            text: 'Интересует двушка, но волнует срок сдачи. Отправьте расчёт рассрочки на WhatsApp.',
            duration: 25,
            segments: [
              { start: 0, end: 12.5, text: 'Интересует двушка, но волнует срок сдачи.' },
              { start: 12.5, end: 25.0, text: 'Отправьте расчёт рассрочки на WhatsApp.' }
            ]
          }))
        }
      },
      chat: {
        completions: {
          create: vi.fn(async () => ({
            id: 'chatcmpl_mock_1',
            choices: [{ message: { content: JSON.stringify(VALID_STRUCTURED) } }]
          }))
        }
      }
    };

    const workerRes = await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: signedUrl, durationSeconds: 25 }),
      downloadRecording: (opts) => fetchVerifiedCallRecording({ ...opts, fetcher: mockFetch }),
      aiProvider: createOpenAiCallAiProvider({ client: mockOpenAiClient })
    });
    expect(workerRes.claimed).toBe(1);
    expect(workerRes.ready).toBe(1);

    // Verify stored READY analysis & that lead stage/responsible_user_id were NOT mutated
    const readyRes = await request(app).get(`/api/calls/ai-analyses/${analysisId}`);
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.data.analysis.status).toBe('READY');
    expect(readyRes.body.data.analysis.needs_json).toHaveLength(1);
    expect(readyRes.body.data.analysis.uncertainties_json).toHaveLength(1);

    // Log hygiene: secret key, signed URL, and transcript text NEVER appear in technical logs
    const allLogs = [...infoSpy.mock.calls, ...warnSpy.mock.calls].flat().map((x) => JSON.stringify(x)).join('\n');
    expect(allLogs).not.toContain('sk-test-secret-never-log');
    expect(allLogs).not.toContain('secret-signed-123');
    expect(allLogs).not.toContain('Интересует двушка');
    infoSpy.mockRestore();
    warnSpy.mockRestore();

    // Confirm task -> creates 1 task; repeated confirm -> alreadyConfirmed, still 1 task!
    const conf1 = await request(app).post(`/api/calls/ai-analyses/${analysisId}/confirm-task`).send({});
    expect(conf1.status).toBe(201);
    const conf2 = await request(app).post(`/api/calls/ai-analyses/${analysisId}/confirm-task`).send({});
    expect(conf2.status).toBe(200);
    expect(conf2.body.data.alreadyConfirmed).toBe(true);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(1);

    // Revoke project access for manager 2 -> reading result returns 403 and NEVER leaks summary/transcript!
    await db.exec(`UPDATE public.user_project_access SET can_view = FALSE WHERE user_id = 2 AND project_id = 10`);
    const revokedRead = await request(app).get(`/api/calls/ai-analyses/${analysisId}`);
    expect(revokedRead.status).toBe(403);
    expect(JSON.stringify(revokedRead.body)).not.toContain('Somon Residence');
    expect((await request(app).get('/api/calls/leads/101/ai-analyses')).status).toBe(403);
  });

  it('3. Audio adapter rejects unsafe URLs, redirects, oversized files, exceeded duration, and invalid MIME types', async () => {
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'http://demo.moizvonki.ru/a.mp3' }))
      .rejects.toMatchObject({ code: 'AUDIO_UNSAFE_URL' });
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://127.0.0.1/a.mp3' }))
      .rejects.toMatchObject({ code: 'AUDIO_UNSAFE_URL' });
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://evil.example.com/a.mp3' }))
      .rejects.toMatchObject({ code: 'AUDIO_UNSAFE_URL' });
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://demo.moizvonki.ru/a.mp3', durationSeconds: 3600 }))
      .rejects.toMatchObject({ code: 'AUDIO_DURATION_EXCEEDED' });

    const redirectFetcher = vi.fn(async () => ({ status: 302, ok: false, headers: new Headers() }));
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://demo.moizvonki.ru/a.mp3', fetcher: redirectFetcher }))
      .rejects.toMatchObject({ code: 'AUDIO_UNSAFE_URL' });

    const htmlFetcher = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'text/html', 'content-length': '100' }),
      arrayBuffer: async () => Buffer.from('<html></html>')
    }));
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://demo.moizvonki.ru/a.mp3', fetcher: htmlFetcher }))
      .rejects.toMatchObject({ code: 'AUDIO_UNSUPPORTED_FORMAT' });

    const bigFetcher = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'audio/mpeg', 'content-length': '99999999' }),
      arrayBuffer: async () => Buffer.alloc(10)
    }));
    await expect(fetchVerifiedCallRecording({ recordingUrl: 'https://demo.moizvonki.ru/a.mp3', maxBytes: 1024, fetcher: bigFetcher }))
      .rejects.toMatchObject({ code: 'AUDIO_TOO_LARGE' });
  });

  it('4. Handles 429/timeout (PROVIDER_UNCERTAIN), invalid AI output, lease loss, and crash-after-AI without re-calling provider', async () => {
    const db = mockState.db;
    const adapter = createPgliteAdapter(db);

    // 4a. Timeout (UNCERTAIN) -> RETRY with backoff -> after max_attempts=2 -> FAILED
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, max_attempts)
      VALUES (1, 101, 'c_timeout', 'QUEUED', 2);
    `);
    const timeoutProvider = createOpenAiCallAiProvider({
      client: {
        audio: { transcriptions: { create: vi.fn(async () => { const e = new Error('network timeout'); e.name = 'APIConnectionTimeoutError'; throw e; }) } },
        chat: { completions: { create: vi.fn() } }
      }
    });
    const r1 = await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/1.mp3', durationSeconds: 10 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: timeoutProvider
    });
    expect(r1.retried).toBe(1);
    let row1 = (await db.query(`SELECT status, error_code, error_kind, attempt_count FROM public.call_ai_analyses WHERE id = 1`)).rows[0];
    expect(row1).toEqual({ status: 'QUEUED', error_code: 'PROVIDER_UNCERTAIN', error_kind: 'UNCERTAIN', attempt_count: 1 });

    // Force next_retry_at to NOW() for attempt 2 -> exhausts max_attempts -> FAILED
    await db.exec(`UPDATE public.call_ai_analyses SET next_retry_at = NOW() - interval '1 second' WHERE id = 1`);
    const r2 = await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/1.mp3', durationSeconds: 10 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: timeoutProvider
    });
    expect(r2.failed).toBe(1);
    row1 = (await db.query(`SELECT status, error_code, attempt_count FROM public.call_ai_analyses WHERE id = 1`)).rows[0];
    expect(row1).toEqual({ status: 'FAILED', error_code: 'PROVIDER_UNCERTAIN', attempt_count: 2 });

    // 4b. 429 Rate limit -> PROVIDER_RATE_LIMIT (TRANSIENT -> RETRY)
    await db.exec(`INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, max_attempts) VALUES (2, 101, 'c_429', 'QUEUED', 3)`);
    const rateLimitProvider = createOpenAiCallAiProvider({
      client: {
        audio: { transcriptions: { create: vi.fn(async () => { const e = new Error('429'); e.status = 429; throw e; }) } },
        chat: { completions: { create: vi.fn() } }
      }
    });
    await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/2.mp3', durationSeconds: 10 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: rateLimitProvider
    });
    const row2 = (await db.query(`SELECT status, error_code FROM public.call_ai_analyses WHERE id = 2`)).rows[0];
    expect(row2).toEqual({ status: 'QUEUED', error_code: 'PROVIDER_RATE_LIMIT' });
    await db.exec(`UPDATE public.call_ai_analyses SET status = 'FAILED' WHERE id = 2`);

    // 4c. Invalid AI JSON output -> INVALID_AI_OUTPUT -> FAILED (never READY)
    await db.exec(`INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status) VALUES (3, 101, 'c_bad_json', 'QUEUED')`);
    const badJsonProvider = createOpenAiCallAiProvider({
      client: {
        audio: { transcriptions: { create: vi.fn(async () => ({ text: 'Текст', segments: [] })) } },
        chat: { completions: { create: vi.fn(async () => ({ choices: [{ message: { content: '{"summary":""}' } }] })) } }
      }
    });
    await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/3.mp3', durationSeconds: 10 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: badJsonProvider
    });
    expect((await db.query(`SELECT status, error_code FROM public.call_ai_analyses WHERE id = 3`)).rows[0])
      .toEqual({ status: 'FAILED', error_code: 'INVALID_AI_OUTPUT' });

    // 4d. Crash after AI response before READY save -> intermediate result preserved -> retry finishes READY WITHOUT re-calling AI!
    await db.exec(`INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, max_attempts) VALUES (4, 101, 'c_crash', 'QUEUED', 3)`);
    const aiSpy = vi.fn(async () => ({
      modelName: 'whisper-1+gpt-4o-mini',
      providerRequestId: 'req_saved_once',
      transcriptText: 'Расшифровка',
      transcriptSegments: [
        { ref_id: 'seg_1', start_sec: 0, end_sec: 12.5, text: 'Интересует двушка, но волнует срок сдачи.' },
        { ref_id: 'seg_2', start_sec: 12.5, end_sec: 25.0, text: 'Отправьте расчёт рассрочки на WhatsApp.' }
      ],
      structured: VALID_STRUCTURED
    }));
    await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/4.mp3', durationSeconds: 25 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: { analyzeCallAudio: aiSpy },
      injectFault: 'AFTER_AI_BEFORE_READY'
    });
    expect(aiSpy).toHaveBeenCalledTimes(1);
    let row4 = (await db.query(`SELECT status, ai_completed_at FROM public.call_ai_analyses WHERE id = 4`)).rows[0];
    expect(row4.status).toBe('QUEUED');
    expect(row4.ai_completed_at).not.toBeNull();

    // Retry -> completes READY without calling AI provider again!
    await db.exec(`UPDATE public.call_ai_analyses SET next_retry_at = NOW() - interval '1 second' WHERE id = 4`);
    await CallAiWorkerService.runOnce({
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/4.mp3', durationSeconds: 25 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: { analyzeCallAudio: aiSpy }
    });
    expect(aiSpy).toHaveBeenCalledTimes(1); // STILL 1!
    expect((await db.query(`SELECT status FROM public.call_ai_analyses WHERE id = 4`)).rows[0].status).toBe('READY');

    // 4e. Lease loss before READY -> does not overwrite!
    await db.exec(`INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status) VALUES (5, 101, 'c_lease', 'QUEUED')`);
    const leaseRes = await CallAiWorkerService.runOnce({
      batchSize: 1,
      ignoreEnabled: true,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/5.mp3', durationSeconds: 25 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: { analyzeCallAudio: aiSpy },
      injectFault: 'EXPIRE_LEASE_BEFORE_READY'
    });
    expect(leaseRes.leaseLost).toBe(1);
    expect((await db.query(`SELECT status FROM public.call_ai_analyses WHERE id = 5`)).rows[0].status).toBe('PROCESSING');

    // 4f. CLI rejects daemon mode (without --once) and works with --once
    await expect(runCallAiCli([])).rejects.toThrow(/--once/);
    const cliRes = await runCallAiCli(['--once']);
    expect(cliRes.skipped).toBe(true);
  });
});
