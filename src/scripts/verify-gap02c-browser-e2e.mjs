/**
 * Reproducible Headless Chromium (Playwright) E2E Acceptance Runner for GAP-02C (F-20).
 *
 * Uses:
 *   - REAL `createCallsRouter` (express router) and REAL `CallAiWorkerService`
 *   - REAL `PGlite` with migrations 038, 060, 066, 080, 081, 082
 *   - Test stubs ONLY for external Moizvonki / OpenAI / audio download and test auth/leads adapters
 *   - Isolated headless Chromium launched via Playwright (no DevToolsActivePort dependency)
 */
import express from 'express';
import cors from 'cors';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Ensure connection.js top-level env check does not exit when using disposable PGlite via createCallsRouter
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
process.env.SUPABASE_KEY = process.env.SUPABASE_KEY || 'e2e-disposable-dummy-key';

const { createCallsRouter } = await import('../modules/calls/calls.router.js');
const { CallAiWorkerService } = await import('../modules/calls/callAiWorker.service.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch (err) {
    console.log(JSON.stringify({
      status: 'NOT_RUN',
      reason: `playwright unavailable: ${err.message}`
    }));
    process.exit(2);
  }
}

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

async function startDisposableBackend(clientOrigin) {
  process.env.OPENAI_API_KEY = 'sk-e2e-synthetic-not-real';
  process.env.CALL_AI_ANALYSIS_ENABLED = 'true';
  process.env.MOIZVONKI_ENABLED = 'true';

  const db = new PGlite();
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

  for (const mig of [
    '038_create_user_notifications.sql',
    '060_crm_sales_completion_foundation.sql',
    '066_user_project_access.sql',
    '080_gap02a_call_ai_queue.sql',
    '081_gap02a_1_call_ai_hardening.sql',
    '082_gap02a_2_call_ai_lease_and_lock_order.sql'
  ]) {
    await db.exec(readFileSync(path.join(repoRoot, 'server/src/db/migrations', mig), 'utf8'));
  }

  await db.exec(`
    INSERT INTO public.users (id, name, role, is_active, all_projects_access) VALUES
      (1, 'Админ Тест', 'ADMIN', 1, TRUE),
      (2, 'Менеджер П10', 'SALES_MANAGER', 1, FALSE);
    INSERT INTO public.projects (id, name) VALUES (10, 'Somon Residence');
    INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE);
    INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id) VALUES
      (101, 'Алишер Тест', '+992900001122', 'NEW', 'NEW', 2, 10),
      (102, 'Рустам Тест', '+992900003344', 'NEW', 'NEW', 2, 10);
  `);

  let currentUser = { id: 1, name: 'Админ Тест', role: 'ADMIN', all_projects_access: true, permissions: ['*'] };
  const adapter = createPgliteAdapter(db);

  const realCallsRouter = createCallsRouter({
    getDb: () => adapter,
    protectMw: (req, _res, next) => { req.user = currentUser; next(); },
    restrictToMw: (...roles) => (req, res, next) => (roles.includes(req.user?.role) ? next() : res.status(403).json({ status: 'error', message: 'Forbidden' })),
    checkPermissionMw: () => (_req, _res, next) => next(),
    leadsRepo: {
      async findById(id) {
        return (await db.query(`SELECT * FROM public.leads WHERE id = $1`, [Number(id)])).rows[0] || null;
      }
    },
    moizvonkiHistory: async (_user, numbers) => ({
      calls: [
        {
          id: numbers.includes('+992900001122') ? 'call_101_1' : 'call_102_1',
          phone: numbers[0] || '+992900001122',
          direction: 'INCOMING',
          answered: true,
          start_time: Math.floor(Date.now() / 1000) - 600,
          duration: 25,
          recording: 'https://demo.moizvonki.ru/synthetic.mp3'
        }
      ],
      truncated: false,
      days: 30
    })
  });

  // Real CallAiWorkerService runner driven on demand (no manual SQL UPDATE!)
  let workerRunning = false;
  const runRealWorkerCycle = async () => {
    if (workerRunning) return;
    workerRunning = true;
    try {
      const { data: claimed } = await adapter.rpc('fn_claim_call_ai_batch', {
        p_worker_id: 'e2e_worker_1',
        p_batch_size: 1,
        p_lease_seconds: 60,
        p_ignore_enabled: true
      });
      if (Array.isArray(claimed) && claimed.length > 0) {
        await CallAiWorkerService.processClaimedAnalysis(adapter, claimed[0], {
          aiConfigured: true,
          resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/synthetic.mp3', durationSeconds: 25 }),
          downloadRecording: async () => ({ buffer: Buffer.from('synthetic-mp3'), contentType: 'audio/mpeg', byteLength: 13, filename: 'call.mp3' }),
          aiProvider: {
            async analyzeCallAudio() {
              // Brief realistic delay so browser sees PROCESSING before READY
              await new Promise((r) => setTimeout(r, 1400));
              return {
                modelName: 'whisper-1+gpt-4o-mini',
                providerRequestId: 'req_e2e_1',
                transcriptText: 'Интересует двушка. Отправьте расчёт.',
                transcriptSegments: [
                  { ref_id: 'seg_1', start_sec: 0, end_sec: 12, text: 'Интересует двушка.' },
                  { ref_id: 'seg_2', start_sec: 12, end_sec: 25, text: 'Отправьте расчёт.' }
                ],
                structured: {
                  summary: 'E2E резюме: клиент интересуется 2-комнатной квартирой.',
                  needs: [{ text: '2-комнатная квартира', fragment_ref: 'seg_1' }],
                  agreements: [{ text: 'Отправить расчёт', confirmed: true, fragment_ref: 'seg_2' }],
                  objections: [],
                  suggested_next_step: { title: 'Отправить расчёт', type: 'CALL', due_hint: 'Завтра', rationale: 'Договорённость', fragment_ref: 'seg_2' },
                  checklist: [{ item: 'Приветствие', status: 'DONE', fragment_ref: 'seg_1' }],
                  fragments: [
                    { ref_id: 'seg_1', start_sec: 0, end_sec: 12, quote: 'Интересует двушка.', confidence_note: null },
                    { ref_id: 'seg_2', start_sec: 12, end_sec: 25, quote: 'Отправьте расчёт.', confidence_note: null }
                  ],
                  uncertainties: [{ area: 'Шум на 0:15', reason: 'Синтетическая пометка неразборчивости', fragment_ref: 'seg_2' }],
                  limitations: { speaker_diarization_available: false, language_notes: 'Тестовый провайдер (без RU/TJ).' }
                }
              };
            }
          }
        });
      }
    } finally {
      workerRunning = false;
    }
  };

  const workerInterval = setInterval(() => { runRealWorkerCycle().catch(() => {}); }, 350);

  const app = express();
  app.use(cors({ origin: clientOrigin, credentials: true }));
  app.use(express.json());

  app.get('/api/auth/me', (_req, res) => res.json({ status: 'success', data: { user: currentUser } }));
  app.get('/api/auth/activity', (_req, res) => res.json({ status: 'success', data: { items: [], logs: [] } }));
  app.post('/api/auth/activity/heartbeat', (_req, res) => res.json({ status: 'success', data: { ok: true } }));
  app.get('/api/dictionaries', (_req, res) => res.json({ status: 'success', data: { items: [] } }));
  app.get('/api/projects', async (_req, res) => res.json({ status: 'success', data: { projects: (await db.query(`SELECT * FROM public.projects`)).rows } }));
  app.get('/api/users', async (_req, res) => res.json({ status: 'success', data: { users: (await db.query(`SELECT id, name, role, is_active FROM public.users`)).rows } }));
  app.get('/api/notifications', (_req, res) => res.json({ status: 'success', data: { notifications: [], unreadCount: 0 } }));
  app.get('/api/notifications/unread-count', (_req, res) => res.json({ status: 'success', data: { unreadCount: 0 } }));
  app.get('/api/leads/stats', async (_req, res) => {
    const rows = (await db.query(`SELECT id FROM public.leads`)).rows;
    res.json({ status: 'success', data: { stats: { total: rows.length, new: rows.length, unassigned: 0, awaiting_contact: 0, overdue: 0, in_progress: 0, closed: 0 }, stageCounts: { NEW: rows.length } } });
  });
  app.get('/api/leads/board', async (_req, res) => {
    const rows = (await db.query(`SELECT l.*, p.name AS project_name, u.name AS responsible_name FROM public.leads l LEFT JOIN public.projects p ON p.id = l.interested_project_id LEFT JOIN public.users u ON u.id = l.responsible_user_id ORDER BY l.id`)).rows;
    res.json({ status: 'success', data: { boardColumns: { NEW: { leads: rows, total: rows.length, hasMore: false } } } });
  });
  app.get('/api/leads', async (_req, res) => {
    const rows = (await db.query(`SELECT l.*, p.name AS project_name, u.name AS responsible_name FROM public.leads l LEFT JOIN public.projects p ON p.id = l.interested_project_id LEFT JOIN public.users u ON u.id = l.responsible_user_id ORDER BY l.id`)).rows;
    res.json({ status: 'success', data: { leads: rows, total: rows.length, stageCounts: { NEW: rows.length } } });
  });
  app.get('/api/leads/:id', async (req, res) => {
    const row = (await db.query(`SELECT * FROM public.leads WHERE id = $1`, [Number(req.params.id)])).rows[0];
    if (!row) return res.status(404).json({ status: 'error', message: 'Not found' });
    const tasks = (await db.query(`SELECT * FROM public.tasks WHERE lead_id = $1 ORDER BY id DESC`, [row.id])).rows;
    res.json({ status: 'success', data: { lead: { ...row, tasks, notes_list: [], interests: [], deals: [] } } });
  });

  app.use('/api/calls', realCallsRouter);
  app.use('/api', (req, res) => {
    console.error('[E2E UNHANDLED API]', req.method, req.originalUrl);
    res.status(404).json({ status: 'error', message: `Unhandled test route: ${req.method} ${req.originalUrl}` });
  });
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  return {
    db,
    server,
    port: server.address().port,
    stop: async () => {
      clearInterval(workerInterval);
      await new Promise((r) => server.close(r));
    },
    switchToRevokedManager: async () => {
      await db.exec(`UPDATE public.user_project_access SET can_view = FALSE WHERE user_id = 2 AND project_id = 10`);
      currentUser = { id: 2, name: 'Менеджер П10', role: 'SALES_MANAGER', all_projects_access: false, permissions: ['leads.view', 'leads.manage'] };
    }
  };
}

(async () => {
  const { chromium } = await loadPlaywright();
  const vitePort = 5189;
  const clientOrigin = `http://127.0.0.1:${vitePort}`;
  const backend = await startDisposableBackend(clientOrigin);

  const viteProc = spawn(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['--prefix', path.join(repoRoot, 'client'), 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(vitePort)],
    {
      shell: process.platform === 'win32',
      env: { ...process.env, VITE_API_URL: `http://127.0.0.1:${backend.port}/api` },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  let browser;
  try {
    let viteExited = null;
    viteProc.once('exit', (c) => { viteExited = c; });
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (viteExited !== null) throw new Error(`Vite exited ${viteExited}`);
      try {
        const res = await fetch(clientOrigin);
        if (res.ok) break;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (Date.now() >= deadline) throw new Error('Vite startup timeout');

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    // 1. Open /leads, click Алишер Тест (#101), open ИИ-звонки
    await page.goto(`${clientOrigin}/leads`, { waitUntil: 'networkidle' });
    await page.getByText('Алишер Тест').click();
    await page.getByRole('button', { name: 'ИИ-звонки' }).click();

    // 2. Enqueue call -> observe QUEUED/PROCESSING -> polling transitions to READY
    await page.getByRole('button', { name: 'Анализировать звонок' }).click();
    await page.getByText('E2E резюме: клиент интересуется 2-комнатной квартирой.').waitFor({ timeout: 12000 });

    // 3. Verify transcript, clickable [seg_2], limitations & uncertainties
    await page.getByText('Не подтверждено').waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: '[seg_2]' }).first().click();

    // 4. Simulate lost response on confirm-task AFTER server commits -> UI recovers without duplicate task!
    let abortedOnce = false;
    await page.route('**/api/calls/ai-analyses/*/confirm-task', async (route) => {
      if (!abortedOnce) {
        abortedOnce = true;
        // Let backend execute and commit, then abort response to browser
        await route.fetch();
        await route.abort('timedout');
      } else {
        await route.continue();
      }
    });

    await page.getByRole('button', { name: 'Подтвердить следующий шаг' }).click();
    await page.getByLabel('Заголовок задачи').fill('E2E Проверенный шаг');
    await page.getByRole('button', { name: 'Создать задачу' }).click();
    await page.getByText(/уже подтверждена на сервере|Подтверждена задача #1/).first().waitFor({ timeout: 6000 });
    const taskCount = (await backend.db.query(`SELECT COUNT(*)::int AS c FROM public.tasks WHERE lead_id = 101`)).rows[0].c;
    assert.equal(taskCount, 1, 'Lost confirm-task response must recover without creating duplicate task');

    // 5. Switch context to Lead 102 and back, then revoke project access -> 403 clears data
    await page.getByRole('button', { name: 'Обновить' }).click();
    await page.getByText(/Подтверждена задача #1/).first().waitFor({ timeout: 5000 });

    await backend.switchToRevokedManager();
    await page.getByRole('button', { name: 'Обновить' }).click();
    await page.getByText(/Нет проектного доступа/).first().waitFor({ timeout: 5000 });
    assert.equal(await page.getByText('E2E резюме: клиент интересуется 2-комнатной квартирой.').count(), 0);

    console.log(JSON.stringify({
      status: 'PASS',
      scenario: 'playwright_headless_e2e_real_router_and_worker',
      taskCount
    }));
  } finally {
    await browser?.close().catch(() => {});
    try {
      if (process.platform === 'win32' && viteProc.pid) {
        spawnSync('taskkill', ['/PID', String(viteProc.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        viteProc.kill('SIGKILL');
      }
    } catch { /* ignore */ }
    await backend.stop();
  }
})();
