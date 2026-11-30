-- =============================================================================
-- Migration 082: Call AI Task Confirmation Lock Order & Live Lease Renewal (GAP-02A.2)
-- Description:
--   Hardens fn_confirm_call_ai_task to:
--   1. Follow unified lock hierarchy:
--      call_ai_analyses (FOR UPDATE) -> leads (FOR UPDATE) ->
--      users (ORDER BY id ASC FOR UPDATE) -> user_project_access (ORDER BY user_id, project_id FOR UPDATE)
--   2. Verify authoritative DB role, is_active, all_projects_access, and
--      user_project_access inside the transaction (never trusting client/JWT claims alone).
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_confirm_call_ai_task(
    p_analysis_id BIGINT,
    p_actor_user_id BIGINT,
    p_actor_role TEXT DEFAULT NULL,
    p_actor_all_projects BOOLEAN DEFAULT NULL,
    p_task_type TEXT DEFAULT 'CALL',
    p_title TEXT DEFAULT NULL,
    p_due_at TIMESTAMPTZ DEFAULT NULL,
    p_due_date TEXT DEFAULT NULL,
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
    -- Lock order 1: call_ai_analyses
    SELECT * INTO v_analysis
    FROM public.call_ai_analyses
    WHERE id = p_analysis_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Анализ не найден');
    END IF;

    -- Lock order 2: leads
    SELECT id, full_name, responsible_user_id, interested_project_id, archived_at
    INTO v_lead
    FROM public.leads
    WHERE id = v_analysis.lead_id
    FOR UPDATE;

    IF NOT FOUND OR v_lead.archived_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'LEAD_NOT_FOUND', 'message', 'Лид не найден');
    END IF;

    v_assignee_id := COALESCE(v_lead.responsible_user_id, p_actor_user_id);

    -- Lock order 3: users (deterministic id ASC order across actor & assignee, matching 073/074/070)
    PERFORM 1
    FROM public.users u
    WHERE u.id IN (p_actor_user_id, v_assignee_id)
    ORDER BY u.id ASC
    FOR UPDATE;

    SELECT id, role, is_active, all_projects_access
    INTO v_actor
    FROM public.users
    WHERE id = p_actor_user_id;

    IF NOT FOUND OR COALESCE(v_actor.is_active, 0) <> 1 THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACTOR_INACTIVE', 'message', 'Пользователь неактивен');
    END IF;

    -- Lock order 4: user_project_access rows for actor & assignee
    PERFORM 1
    FROM public.user_project_access upa
    WHERE upa.user_id IN (p_actor_user_id, v_assignee_id)
    ORDER BY upa.user_id ASC, upa.project_id ASC
    FOR UPDATE;

    -- Authoritative role & project access check from DB (never trust p_actor_role / p_actor_all_projects alone)
    IF NOT (v_actor.role = 'ADMIN' AND COALESCE(v_actor.all_projects_access, FALSE))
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

    IF v_actor.role NOT IN ('ADMIN', 'DIRECTOR')
       AND v_lead.responsible_user_id IS DISTINCT FROM p_actor_user_id THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Нет доступа к подтверждению задачи по этому лиду');
    END IF;

    -- Idempotent repeat returns THIS analysis's exact confirmed task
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

    SELECT id, role, is_active, all_projects_access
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

REVOKE ALL ON FUNCTION public.fn_confirm_call_ai_task(BIGINT, BIGINT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_confirm_call_ai_task(BIGINT, BIGINT, TEXT, BOOLEAN, TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, TEXT) TO service_role, postgres;

COMMIT;
