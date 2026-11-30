-- =============================================================================
-- Migration 081: Call AI Hardening (GAP-02A.1)
-- Description:
--   1. Adds request_fingerprint and limitations_json to public.call_ai_analyses.
--   2. Adds fn_confirm_call_ai_task(...) for atomic, lock-verified task confirmation.
--   3. Adds fn_renew_call_ai_lease(...) for safe owner-verified lease extension.
--   4. Hardens fn_claim_call_ai_batch and fn_complete_call_ai_analysis so:
--      - expired PROCESSING on last attempt never hangs (transitions to FAILED,
--        unless ai_completed_at + result_payload_json are already saved for recovery).
-- =============================================================================

BEGIN;

ALTER TABLE public.call_ai_analyses
    ADD COLUMN IF NOT EXISTS request_fingerprint TEXT,
    ADD COLUMN IF NOT EXISTS limitations_json JSONB;

CREATE OR REPLACE FUNCTION public.fn_renew_call_ai_lease(
    p_analysis_id BIGINT,
    p_lease_token TEXT,
    p_lease_seconds INT DEFAULT 180
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_updated public.call_ai_analyses%ROWTYPE;
BEGIN
    UPDATE public.call_ai_analyses
    SET
        lease_expires_at = NOW() + make_interval(secs => GREATEST(30, COALESCE(p_lease_seconds, 180))),
        updated_at = NOW()
    WHERE id = p_analysis_id
      AND status = 'PROCESSING'
      AND lease_token = p_lease_token
      AND lease_expires_at > NOW()
    RETURNING * INTO v_updated;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'LEASE_LOST');
    END IF;

    RETURN jsonb_build_object('ok', true, 'lease_expires_at', v_updated.lease_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_claim_call_ai_batch(
    p_worker_id TEXT,
    p_batch_size INT DEFAULT 1,
    p_lease_seconds INT DEFAULT 180,
    p_ignore_enabled BOOLEAN DEFAULT FALSE
)
RETURNS SETOF public.call_ai_analyses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_settings public.call_ai_settings%ROWTYPE;
    v_token TEXT;
BEGIN
    SELECT * INTO v_settings FROM public.call_ai_settings WHERE id = 1;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF NOT COALESCE(p_ignore_enabled, FALSE) AND NOT COALESCE(v_settings.is_enabled, FALSE) THEN
        RETURN;
    END IF;

    UPDATE public.call_ai_settings
    SET last_run_at = NOW(), updated_at = NOW()
    WHERE id = 1;

    -- Sweep expired PROCESSING leases on exhausted attempts:
    -- 1) If AI result was already saved, allow 1 recovery attempt without re-calling OpenAI.
    UPDATE public.call_ai_analyses
    SET
        status = 'QUEUED',
        next_retry_at = NOW(),
        max_attempts = attempt_count + 1,
        lease_token = NULL,
        lease_expires_at = NULL,
        locked_by = NULL,
        updated_at = NOW()
    WHERE status = 'PROCESSING'
      AND lease_expires_at <= NOW()
      AND attempt_count >= max_attempts
      AND ai_completed_at IS NOT NULL
      AND result_payload_json IS NOT NULL;

    -- 2) Otherwise transition exhausted expired PROCESSING to FAILED so it never hangs forever.
    UPDATE public.call_ai_analyses
    SET
        status = 'FAILED',
        error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
        error_kind = 'PERMANENT',
        last_error = 'Истёк lease обработки на последней попытке',
        lease_token = NULL,
        lease_expires_at = NULL,
        locked_by = NULL,
        updated_at = NOW()
    WHERE status = 'PROCESSING'
      AND lease_expires_at <= NOW()
      AND attempt_count >= max_attempts
      AND (ai_completed_at IS NULL OR result_payload_json IS NULL);

    v_token := md5(random()::text || clock_timestamp()::text || COALESCE(p_worker_id, ''));

    RETURN QUERY
    WITH candidates AS (
        SELECT id
        FROM public.call_ai_analyses
        WHERE (
            (status = 'QUEUED' AND next_retry_at <= NOW())
            OR (status = 'PROCESSING' AND lease_expires_at <= NOW())
        )
          AND attempt_count < max_attempts
        ORDER BY next_retry_at ASC, id ASC
        LIMIT GREATEST(1, LEAST(COALESCE(p_batch_size, 1), 50))
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.call_ai_analyses a
    SET
        status = 'PROCESSING',
        lease_token = v_token || '_' || a.id::text,
        lease_expires_at = NOW() + make_interval(secs => GREATEST(30, COALESCE(p_lease_seconds, 180))),
        locked_by = p_worker_id,
        attempt_count = a.attempt_count + 1,
        updated_at = NOW()
    FROM candidates c
    WHERE a.id = c.id
    RETURNING a.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_complete_call_ai_analysis(
    p_analysis_id BIGINT,
    p_lease_token TEXT,
    p_outcome TEXT,
    p_data JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_row public.call_ai_analyses%ROWTYPE;
    v_backoff INT;
BEGIN
    SELECT * INTO v_row
    FROM public.call_ai_analyses
    WHERE id = p_analysis_id
      AND status = 'PROCESSING'
      AND lease_token = p_lease_token
      AND lease_expires_at > NOW()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'LEASE_LOST');
    END IF;

    IF p_outcome = 'READY' THEN
        UPDATE public.call_ai_analyses
        SET
            status = 'READY',
            model_name = COALESCE(p_data->>'model_name', model_name),
            provider_request_id = COALESCE(p_data->>'provider_request_id', provider_request_id),
            summary = p_data->>'summary',
            transcript_text = p_data->>'transcript_text',
            transcript_segments_json = COALESCE(p_data->'transcript_segments_json', '[]'::jsonb),
            needs_json = COALESCE(p_data->'needs_json', '[]'::jsonb),
            agreements_json = COALESCE(p_data->'agreements_json', '[]'::jsonb),
            objections_json = COALESCE(p_data->'objections_json', '[]'::jsonb),
            suggested_next_step_json = p_data->'suggested_next_step_json',
            checklist_json = COALESCE(p_data->'checklist_json', '[]'::jsonb),
            fragments_json = COALESCE(p_data->'fragments_json', '[]'::jsonb),
            uncertainties_json = COALESCE(p_data->'uncertainties_json', '[]'::jsonb),
            limitations_json = p_data->'limitations_json',
            audio_meta_json = COALESCE(p_data->'audio_meta_json', audio_meta_json),
            result_payload_json = COALESCE(p_data->'result_payload_json', result_payload_json),
            ai_completed_at = COALESCE(ai_completed_at, NOW()),
            analyzed_at = NOW(),
            error_code = NULL,
            error_kind = NULL,
            last_error = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            locked_by = NULL,
            updated_at = NOW()
        WHERE id = p_analysis_id;

        UPDATE public.call_ai_settings
        SET last_success_at = NOW(), last_error = NULL, updated_at = NOW()
        WHERE id = 1;

        RETURN jsonb_build_object('ok', true, 'status', 'READY');
    ELSIF p_outcome IN ('NO_RECORDING', 'NOT_CONFIGURED') THEN
        UPDATE public.call_ai_analyses
        SET
            status = p_outcome,
            error_code = p_outcome,
            error_kind = 'PERMANENT',
            last_error = p_data->>'last_error',
            lease_token = NULL,
            lease_expires_at = NULL,
            locked_by = NULL,
            updated_at = NOW()
        WHERE id = p_analysis_id;

        RETURN jsonb_build_object('ok', true, 'status', p_outcome);
    ELSIF p_outcome = 'RETRY' AND (v_row.attempt_count < v_row.max_attempts OR (v_row.ai_completed_at IS NOT NULL AND v_row.result_payload_json IS NOT NULL)) THEN
        v_backoff := GREATEST(5, COALESCE((p_data->>'backoff_seconds')::INT, 30 * v_row.attempt_count));
        UPDATE public.call_ai_analyses
        SET
            status = 'QUEUED',
            max_attempts = CASE WHEN v_row.attempt_count >= v_row.max_attempts THEN v_row.attempt_count + 1 ELSE v_row.max_attempts END,
            next_retry_at = NOW() + make_interval(secs => v_backoff),
            error_code = p_data->>'error_code',
            error_kind = COALESCE(p_data->>'error_kind', 'TRANSIENT'),
            last_error = p_data->>'last_error',
            lease_token = NULL,
            lease_expires_at = NULL,
            locked_by = NULL,
            updated_at = NOW()
        WHERE id = p_analysis_id;

        RETURN jsonb_build_object('ok', true, 'status', 'QUEUED', 'backoff_seconds', v_backoff);
    ELSE
        UPDATE public.call_ai_analyses
        SET
            status = 'FAILED',
            error_code = COALESCE(p_data->>'error_code', 'MAX_ATTEMPTS_EXCEEDED'),
            error_kind = COALESCE(p_data->>'error_kind', 'PERMANENT'),
            last_error = p_data->>'last_error',
            lease_token = NULL,
            lease_expires_at = NULL,
            locked_by = NULL,
            updated_at = NOW()
        WHERE id = p_analysis_id;

        RETURN jsonb_build_object('ok', true, 'status', 'FAILED');
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_confirm_call_ai_task(
    p_analysis_id BIGINT,
    p_actor_user_id BIGINT,
    p_actor_role TEXT,
    p_actor_all_projects BOOLEAN,
    p_task_type TEXT,
    p_title TEXT,
    p_due_at TIMESTAMPTZ,
    p_due_date TEXT,
    p_due_date_only BOOLEAN DEFAULT FALSE,
    p_timezone TEXT DEFAULT 'Asia/Dushanbe'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_analysis public.call_ai_analyses%ROWTYPE;
    v_lead RECORD;
    v_actor RECORD;
    v_assignee RECORD;
    v_assignee_id BIGINT;
    v_has_access BOOLEAN := FALSE;
    v_task public.tasks%ROWTYPE;
BEGIN
    SELECT * INTO v_analysis
    FROM public.call_ai_analyses
    WHERE id = p_analysis_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Анализ не найден');
    END IF;

    SELECT id, full_name, responsible_user_id, interested_project_id, archived_at
    INTO v_lead
    FROM public.leads
    WHERE id = v_analysis.lead_id
    FOR UPDATE;

    IF NOT FOUND OR v_lead.archived_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'LEAD_NOT_FOUND', 'message', 'Лид не найден');
    END IF;

    SELECT id, is_active, all_projects_access
    INTO v_actor
    FROM public.users
    WHERE id = p_actor_user_id;

    IF NOT FOUND OR COALESCE(v_actor.is_active, 0) <> 1 THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACTOR_INACTIVE', 'message', 'Пользователь неактивен');
    END IF;

    IF NOT (p_actor_role = 'ADMIN' AND COALESCE(p_actor_all_projects, TRUE))
       AND NOT COALESCE(v_actor.all_projects_access, FALSE) THEN
        IF v_lead.interested_project_id IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Нет проектного доступа к этому клиенту');
        END IF;
        SELECT EXISTS(
            SELECT 1 FROM public.user_project_access
            WHERE user_id = p_actor_user_id
              AND project_id = v_lead.interested_project_id
              AND can_view = TRUE
        ) INTO v_has_access;
        IF NOT v_has_access THEN
            RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Нет проектного доступа к звонкам этого клиента');
        END IF;
    END IF;

    IF p_actor_role NOT IN ('ADMIN', 'DIRECTOR')
       AND v_lead.responsible_user_id IS DISTINCT FROM p_actor_user_id THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Нет доступа к подтверждению задачи по этому лиду');
    END IF;

    -- Idempotent repeat returns THIS analysis's exact confirmed task (never searches arbitrary tasks)
    IF v_analysis.confirmed_task_id IS NOT NULL THEN
        SELECT * INTO v_task FROM public.tasks WHERE id = v_analysis.confirmed_task_id;
        RETURN jsonb_build_object(
            'ok', true,
            'already_confirmed', true,
            'analysis', row_to_json(v_analysis),
            'task', row_to_json(v_task)
        );
    END IF;

    IF v_analysis.status <> 'READY' THEN
        RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'ANALYSIS_NOT_READY', 'message', 'Подтверждение задачи доступно только для завершённого анализа (READY)');
    END IF;

    v_assignee_id := COALESCE(v_lead.responsible_user_id, p_actor_user_id);
    SELECT id, is_active, all_projects_access
    INTO v_assignee
    FROM public.users
    WHERE id = v_assignee_id;

    IF NOT FOUND OR COALESCE(v_assignee.is_active, 0) <> 1 THEN
        RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'ASSIGNEE_INACTIVE', 'message', 'Ответственный менеджер неактивен');
    END IF;

    IF NOT COALESCE(v_assignee.all_projects_access, FALSE) THEN
        IF v_lead.interested_project_id IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'ASSIGNEE_NO_PROJECT_ACCESS', 'message', 'У исполнителя нет проектного доступа');
        END IF;
        SELECT EXISTS(
            SELECT 1 FROM public.user_project_access
            WHERE user_id = v_assignee_id
              AND project_id = v_lead.interested_project_id
              AND can_view = TRUE
        ) INTO v_has_access;
        IF NOT v_has_access THEN
            RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'ASSIGNEE_NO_PROJECT_ACCESS', 'message', 'У исполнителя нет доступа к проекту лида');
        END IF;
    END IF;

    INSERT INTO public.tasks (
        lead_id, assigned_user_id, created_by, type, title,
        due_at, due_date, due_date_only, timezone, rule_key, idempotency_key, status
    )
    VALUES (
        v_lead.id, v_assignee_id, p_actor_user_id, p_task_type, p_title,
        p_due_at, p_due_date, COALESCE(p_due_date_only, FALSE), COALESCE(p_timezone, 'Asia/Dushanbe'),
        'AI_CONFIRMED_STEP', 'ai_task_' || v_analysis.id::text, 'OPEN'
    )
    RETURNING * INTO v_task;

    UPDATE public.call_ai_analyses
    SET
        confirmed_task_id = v_task.id,
        confirmed_by = p_actor_user_id,
        confirmed_at = NOW(),
        updated_at = NOW()
    WHERE id = v_analysis.id
      AND confirmed_task_id IS NULL
    RETURNING * INTO v_analysis;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONCURRENT_CONFIRMATION_CONFLICT';
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'already_confirmed', false,
        'analysis', row_to_json(v_analysis),
        'task', row_to_json(v_task)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_renew_call_ai_lease(BIGINT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_renew_call_ai_lease(BIGINT, TEXT, INT) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_confirm_call_ai_task(BIGINT, BIGINT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_confirm_call_ai_task(BIGINT, BIGINT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT) TO service_role, postgres;

COMMIT;
