import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { CallAiWorkerService } from '../callAiWorker.service.js';

function createPgliteAdapter(db, { onRenew = null } = {}) {
  return {
    from(table) {
      const state = { table, filters: [], orderCol: null, orderAsc: true, limitVal: null, singleMode: null };
      const builder = {
        select() { return builder; },
        eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
        order(col, { ascending = true } = {}) { state.orderCol = col; state.orderAsc = ascending; return builder; },
        limit(n) { state.limitVal = n; return builder; },
        single() { state.singleMode = 'single'; return builder; },
        maybeSingle() { state.singleMode = 'maybe'; return builder; },
        async then(resolve) {
          try {
            const params = [];
            const whereParts = state.filters.map((f) => {
              params.push(f.val);
              return `${f.col} ${f.op} $${params.length}`;
            });
            const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
            const res = await db.query(`SELECT * FROM public.${state.table} ${whereSql}`, params);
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
        if (onRenew) onRenew(params);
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

const VALID_STRUCTURED = {
  summary: 'Резюме звонка',
  needs: [{ text: 'Двушка', fragment_ref: 'seg_1' }],
  agreements: [],
  objections: [],
  suggested_next_step: { title: 'Позвонить', type: 'CALL', due_hint: null, rationale: 'План', fragment_ref: 'seg_1' },
  checklist: [{ item: 'Приветствие', status: 'DONE', fragment_ref: 'seg_1' }],
  fragments: [{ ref_id: 'seg_1', start_sec: 0, end_sec: 5, quote: 'Привет', confidence_note: null }],
  uncertainties: [],
  limitations: { speaker_diarization_available: false, language_notes: 'Без диаризации' }
};

describe('GAP-02A.2: Live Lease Renewal, Abort on Lease Loss & Transactional Lock/Trigger Rollback', () => {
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
    await db.exec(readFileSync('src/db/migrations/082_gap02a_2_call_ai_lease_and_lock_order.sql', 'utf8'));

    await db.exec(`
      INSERT INTO public.users (id, name, role, is_active, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', 1, TRUE),
        (2, 'Менеджер П10', 'SALES_MANAGER', 1, FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE);
      INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id) VALUES
        (101, 'Лид П10', '+992900001122', 'NEW', 'NEW', 2, 10);
    `);
  }, 40000);

  beforeEach(async () => {
    await db.exec(`TRUNCATE public.call_ai_analyses, public.tasks RESTART IDENTITY CASCADE`);
    await db.exec(`UPDATE public.users SET role = 'SALES_MANAGER', is_active = 1, all_projects_access = FALSE WHERE id = 2`);
    await db.exec(`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (2, 10, TRUE) ON CONFLICT (user_id, project_id) DO UPDATE SET can_view = TRUE`);
  });

  it('1. Long processing exceeding initial lease renews lease, blocks second worker claim, avoids duplicate AI calls, and cleans up timers', async () => {
    let renewCount = 0;
    const adapter = createPgliteAdapter(db, { onRenew: () => { renewCount += 1; } });

    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, lease_token, lease_expires_at, locked_by, attempt_count)
      VALUES (1, 101, 'c_long', 'PROCESSING', 'tok_long', NOW() + interval '120 milliseconds', 'w1', 1);
    `);
    const claimed = (await db.query(`SELECT * FROM public.call_ai_analyses WHERE id = 1`)).rows[0];

    const setIntSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntSpy = vi.spyOn(globalThis, 'clearInterval');

    let secondWorkerClaimed = 0;
    const aiSpy = vi.fn(async ({ signal }) => {
      expect(signal.aborted).toBe(false);
      // Sleep 220ms (> initial 120ms lease) while heartbeat renews every 35ms!
      await new Promise((r) => setTimeout(r, 110));
      const w2Claim = await adapter.rpc('fn_claim_call_ai_batch', {
        p_worker_id: 'w2', p_batch_size: 1, p_lease_seconds: 60, p_ignore_enabled: true
      });
      secondWorkerClaimed = w2Claim.data.length;
      await new Promise((r) => setTimeout(r, 110));
      return {
        modelName: 'whisper-1+gpt-4o-mini',
        providerRequestId: 'req_long',
        transcriptText: 'Привет',
        transcriptSegments: [{ ref_id: 'seg_1', start_sec: 0, end_sec: 5, text: 'Привет' }],
        structured: VALID_STRUCTURED
      };
    });

    const res = await CallAiWorkerService.processClaimedAnalysis(adapter, claimed, {
      leaseSeconds: 30,
      renewIntervalMs: 35,
      resolveRecording: async () => ({ found: true, recordingUrl: 'https://demo.moizvonki.ru/long.mp3', durationSeconds: 5 }),
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: { analyzeCallAudio: aiSpy }
    });

    expect(res.outcome).toBe('READY');
    expect(renewCount).toBeGreaterThanOrEqual(2);
    expect(secondWorkerClaimed).toBe(0);
    expect(aiSpy).toHaveBeenCalledTimes(1);
    expect(clearIntSpy).toHaveBeenCalledTimes(setIntSpy.mock.calls.length);
    setIntSpy.mockRestore();
    clearIntSpy.mockRestore();
  });

  it('2. Lease loss / renewal failure aborts current step, prevents next external step & READY write, and cleans up timers', async () => {
    const adapter = createPgliteAdapter(db);
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, lease_token, lease_expires_at, locked_by, attempt_count)
      VALUES (2, 101, 'c_lose', 'PROCESSING', 'tok_lose', NOW() + interval '30 seconds', 'w1', 1);
    `);
    const claimed = (await db.query(`SELECT * FROM public.call_ai_analyses WHERE id = 2`)).rows[0];

    const setIntSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntSpy = vi.spyOn(globalThis, 'clearInterval');
    const aiSpy = vi.fn();

    const res = await CallAiWorkerService.processClaimedAnalysis(adapter, claimed, {
      leaseSeconds: 30,
      renewIntervalMs: 20,
      resolveRecording: async (_db, _a, { signal }) => {
        // Simulate another worker stealing / expiring the lease while resolving recording
        await db.exec(`UPDATE public.call_ai_analyses SET lease_token = 'stolen_tok' WHERE id = 2`);
        await new Promise((r) => setTimeout(r, 60));
        expect(signal.aborted).toBe(true);
        return { found: true, recordingUrl: 'https://demo.moizvonki.ru/2.mp3', durationSeconds: 5 };
      },
      downloadRecording: async () => ({ buffer: Buffer.from('abc'), contentType: 'audio/mpeg', byteLength: 3, filename: 'call.mp3' }),
      aiProvider: { analyzeCallAudio: aiSpy }
    });

    expect(res.outcome).toBe('LEASE_LOST');
    expect(aiSpy).not.toHaveBeenCalled();
    expect((await db.query(`SELECT status FROM public.call_ai_analyses WHERE id = 2`)).rows[0].status).toBe('PROCESSING');
    expect(clearIntSpy).toHaveBeenCalledTimes(setIntSpy.mock.calls.length);
    setIntSpy.mockRestore();
    clearIntSpy.mockRestore();
  });

  it('3. fn_confirm_call_ai_task enforces authoritative DB role/access/active status (ignoring stale JWT args) and rolls back on SQL trigger failure after INSERT tasks', async () => {
    const adapter = createPgliteAdapter(db);
    await db.exec(`
      INSERT INTO public.call_ai_analyses (id, lead_id, external_call_id, status, summary)
      VALUES (3, 101, 'c_confirm', 'READY', 'Summary');
    `);

    // 3a. Stale JWT claims p_actor_role='ADMIN', p_actor_all_projects=TRUE, but DB has SALES_MANAGER + revoked project access -> 403!
    await db.exec(`UPDATE public.user_project_access SET can_view = FALSE WHERE user_id = 2 AND project_id = 10`);
    const revokedRes = await adapter.rpc('fn_confirm_call_ai_task', {
      p_analysis_id: 3, p_actor_user_id: 2, p_actor_role: 'ADMIN', p_actor_all_projects: true,
      p_task_type: 'CALL', p_title: 'Шаг', p_due_at: '2026-12-01T10:00:00Z',
      p_due_date: '2026-12-01', p_due_date_only: false, p_timezone: 'Asia/Dushanbe'
    });
    expect(revokedRes.data.ok).toBe(false);
    expect(revokedRes.data.status).toBe(403);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(0);

    // Restore access, deactivate user 2 -> 403 ACTOR_INACTIVE
    await db.exec(`UPDATE public.user_project_access SET can_view = TRUE WHERE user_id = 2 AND project_id = 10`);
    await db.exec(`UPDATE public.users SET is_active = 0 WHERE id = 2`);
    const inactiveRes = await adapter.rpc('fn_confirm_call_ai_task', {
      p_analysis_id: 3, p_actor_user_id: 2, p_actor_role: 'ADMIN', p_actor_all_projects: true,
      p_task_type: 'CALL', p_title: 'Шаг', p_due_at: '2026-12-01T10:00:00Z',
      p_due_date: '2026-12-01', p_due_date_only: false, p_timezone: 'Asia/Dushanbe'
    });
    expect(inactiveRes.data.ok).toBe(false);
    expect(inactiveRes.data.code).toBe('ACTOR_INACTIVE');
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(0);

    // 3b. Restore active user 2, install REAL SQL trigger failing UPDATE call_ai_analyses AFTER INSERT tasks -> full rollback!
    await db.exec(`UPDATE public.users SET is_active = 1 WHERE id = 2`);
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.fn_test_fail_confirm_update()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.confirmed_task_id IS NOT NULL THEN
          RAISE EXCEPTION 'FORCED_UPDATE_FAILURE_AFTER_TASK_INSERT';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_test_fail_confirm_update
      BEFORE UPDATE ON public.call_ai_analyses
      FOR EACH ROW EXECUTE FUNCTION public.fn_test_fail_confirm_update();
    `);

    await expect(
      adapter.rpc('fn_confirm_call_ai_task', {
        p_analysis_id: 3, p_actor_user_id: 2, p_actor_role: 'SALES_MANAGER', p_actor_all_projects: false,
        p_task_type: 'CALL', p_title: 'Шаг', p_due_at: '2026-12-01T10:00:00Z',
        p_due_date: '2026-12-01', p_due_date_only: false, p_timezone: 'Asia/Dushanbe'
      })
    ).rejects.toThrow(/FORCED_UPDATE_FAILURE_AFTER_TASK_INSERT/);

    // Verify INSERT INTO tasks was COMPLETELY rolled back and confirmed_task_id remains NULL!
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(0);
    expect((await db.query(`SELECT confirmed_task_id FROM public.call_ai_analyses WHERE id = 3`)).rows[0].confirmed_task_id).toBeNull();

    // Clean up trigger -> confirmation succeeds cleanly
    await db.exec(`DROP TRIGGER trg_test_fail_confirm_update ON public.call_ai_analyses; DROP FUNCTION public.fn_test_fail_confirm_update();`);
    const okRes = await adapter.rpc('fn_confirm_call_ai_task', {
      p_analysis_id: 3, p_actor_user_id: 2, p_actor_role: 'SALES_MANAGER', p_actor_all_projects: false,
      p_task_type: 'CALL', p_title: 'Шаг', p_due_at: '2026-12-01T10:00:00Z',
      p_due_date: '2026-12-01', p_due_date_only: false, p_timezone: 'Asia/Dushanbe'
    });
    expect(okRes.data.ok).toBe(true);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.tasks`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT confirmed_task_id FROM public.call_ai_analyses WHERE id = 3`)).rows[0].confirmed_task_id).toBe(okRes.data.task.id);
  });
});
