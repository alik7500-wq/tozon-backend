/**
 * Reproducible Headless Chromium (Playwright) E2E Acceptance Runner for GAP-02C (F-20).
 *
 * Launches:
 *   1. Disposable Express + PGlite HTTP backend (ephemeral port, migrations 038/060/066/080-082,
 *      synthetic leads, controllable test AI provider — NO real recordings or OpenAI).
 *   2. Client Vite dev server (ephemeral port, VITE_API_URL pointing to disposable backend).
 *   3. Isolated headless Chromium via Playwright (independent of user Chrome DevToolsActivePort).
 *
 * Exits with code 2 (NOT_RUN) if `playwright` is not installed in the environment.
 */
import express from 'express';
import cors from 'cors';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    console.log(JSON.stringify({
      status: 'NOT_RUN',
      reason: 'playwright is not installed (run `npm i -D playwright && npx playwright install chromium` in test env)'
    }));
    process.exit(2);
  }
}

async function startDisposableBackend(clientOrigin) {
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

  const currentUser = { id: 1, name: 'Админ Тест', role: 'ADMIN', all_projects_access: true, permissions: ['*'] };
  const revokedLeads = new Set();

  const app = express();
  app.use(cors({ origin: clientOrigin, credentials: true }));
  app.use(express.json());

  app.get('/api/auth/me', (_req, res) => res.json({ status: 'success', data: { user: currentUser } }));
  app.get('/api/projects', async (_req, res) => res.json({ status: 'success', data: { projects: (await db.query(`SELECT * FROM public.projects`)).rows } }));
  app.get('/api/users', async (_req, res) => res.json({ status: 'success', data: { users: (await db.query(`SELECT id, name, role, is_active FROM public.users`)).rows } }));
  app.get('/api/notifications', (_req, res) => res.json({ status: 'success', data: { notifications: [], unreadCount: 0 } }));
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

  app.get('/api/calls/leads/:id', (req, res) => {
    if (revokedLeads.has(Number(req.params.id))) return res.status(403).json({ status: 'error', message: 'Нет проектного доступа' });
    res.json({
      status: 'success',
      data: {
        calls: [{ id: `call_${req.params.id}_1`, phone: '+992900001122', direction: 'INCOMING', answered: true, start_time: Math.floor(Date.now() / 1000) - 600, duration: 25, recording: 'https://demo.moizvonki.ru/synthetic.mp3' }],
        truncated: false,
        days: 30
      }
    });
  });

  app.get('/api/calls/leads/:id/ai-analyses', async (req, res) => {
    if (revokedLeads.has(Number(req.params.id))) return res.status(403).json({ status: 'error', message: 'Нет проектного доступа' });
    const rows = (await db.query(`SELECT * FROM public.call_ai_analyses WHERE lead_id = $1 ORDER BY created_at DESC`, [Number(req.params.id)])).rows;
    res.json({ status: 'success', data: { aiConfigured: true, analyses: rows } });
  });

  app.post('/api/calls/leads/:id/ai-analyses', async (req, res) => {
    const leadId = Number(req.params.id);
    const extId = String(req.body?.external_call_id || '');
    const key = String(req.body?.idempotency_key || `e2e_${leadId}_${extId}`);
    const existing = (await db.query(`SELECT * FROM public.call_ai_analyses WHERE idempotency_key = $1`, [key])).rows[0];
    if (existing) return res.json({ status: 'success', data: { analysis: existing, alreadyQueued: true } });

    const inserted = (await db.query(
      `INSERT INTO public.call_ai_analyses (lead_id, project_id, external_call_id, requested_by, status, checklist_version, idempotency_key)
       VALUES ($1, 10, $2, $3, 'QUEUED', 'v1.0', $4) RETURNING *`,
      [leadId, extId, currentUser.id, key]
    )).rows[0];
    res.status(202).json({ status: 'success', data: { analysis: inserted } });

    setTimeout(async () => {
      await db.query(
        `UPDATE public.call_ai_analyses
         SET status = 'READY',
             summary = 'E2E резюме: клиент интересуется 2-комнатной квартирой.',
             transcript_text = 'Интересует двушка. Отправьте расчёт.',
             transcript_segments_json = $1::jsonb,
             needs_json = $2::jsonb,
             suggested_next_step_json = $3::jsonb,
             limitations_json = $4::jsonb,
             analyzed_at = NOW()
         WHERE id = $5 AND status = 'QUEUED'`,
        [
          JSON.stringify([
            { ref_id: 'seg_1', start_sec: 0, end_sec: 12, text: 'Интересует двушка.' },
            { ref_id: 'seg_2', start_sec: 12, end_sec: 25, text: 'Отправьте расчёт.' }
          ]),
          JSON.stringify([{ text: '2-комнатная квартира', fragment_ref: 'seg_1' }]),
          JSON.stringify({ title: 'Отправить расчёт', type: 'CALL', due_hint: 'Завтра', rationale: 'Договорённость', fragment_ref: 'seg_2' }),
          JSON.stringify({ speaker_diarization_available: false, language_notes: 'Тестовый провайдер (без RU/TJ).' }),
          inserted.id
        ]
      );
    }, 1200);
  });

  app.post('/api/calls/ai-analyses/:id/confirm-task', async (req, res) => {
    const rpcRes = (await db.query(
      `SELECT public.fn_confirm_call_ai_task($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10) AS res`,
      [
        Number(req.params.id), currentUser.id, currentUser.role, true,
        req.body?.type || 'CALL', req.body?.title || 'E2E Шаг',
        req.body?.due_at || null, req.body?.due_date || '2026-12-01',
        Boolean(req.body?.due_date_only), req.body?.timezone || 'Asia/Dushanbe'
      ]
    )).rows[0].res;
    if (!rpcRes.ok) return res.status(rpcRes.status || 400).json({ status: 'error', message: rpcRes.message });
    res.status(rpcRes.already_confirmed ? 200 : 201).json({ status: 'success', data: { task: rpcRes.task, analysis: rpcRes.analysis, alreadyConfirmed: rpcRes.already_confirmed } });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, port: server.address().port, revokedLeads };
}

(async () => {
  const { chromium } = await loadPlaywright();
  const vitePort = 5189;
  const clientOrigin = `http://localhost:${vitePort}`;
  const { server, port: apiPort, revokedLeads } = await startDisposableBackend(clientOrigin);

  const viteProc = spawn(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['--prefix', path.join(repoRoot, 'client'), 'run', 'dev', '--', '--port', String(vitePort)],
    {
      env: { ...process.env, VITE_API_URL: `http://127.0.0.1:${apiPort}/api` },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  let browser;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Vite startup timeout')), 20000);
      viteProc.stdout.on('data', (d) => {
        if (d.toString().includes(String(vitePort))) {
          clearTimeout(timeout);
          resolve();
        }
      });
      viteProc.once('exit', (c) => { clearTimeout(timeout); reject(new Error(`Vite exited ${c}`)); });
    });

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`${clientOrigin}/leads`, { waitUntil: 'networkidle' });
    await page.getByText('Алишер Тест').click();
    await page.getByRole('button', { name: 'ИИ-звонки' }).click();
    await page.getByRole('button', { name: 'Анализировать звонок' }).click();
    await page.getByText('E2E резюме: клиент интересуется 2-комнатной квартирой.').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: '[seg_2]' }).first().click();
    await page.getByRole('button', { name: 'Подтвердить следующий шаг' }).click();
    await page.getByLabel('Заголовок задачи').fill('E2E Проверенный шаг');
    await page.getByRole('button', { name: 'Создать задачу' }).click();
    await page.getByText(/Подтверждена задача #1/).waitFor({ timeout: 5000 });

    revokedLeads.add(101);
    await page.getByRole('button', { name: 'Обновить' }).click();
    await page.getByText('Нет проектного доступа').waitFor({ timeout: 5000 });

    assert.ok(true);
    console.log(JSON.stringify({ status: 'PASS', scenario: 'playwright_headless_e2e' }));
  } finally {
    await browser?.close().catch(() => {});
    try { viteProc.kill('SIGKILL'); } catch { /* ignore */ }
    await new Promise((r) => server.close(r));
  }
})();
