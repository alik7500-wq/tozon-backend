-- =============================================================================
-- Migration 080: Call AI Analysis Persistent Queue, Lease, Settings & Guard (GAP-02A / F-20)
-- Description:
--   1. Extends public.call_ai_analyses with persistent queue, lease, retry/backoff,
--      structured transcript/needs/uncertainties, intermediate result preservation,
--      and task confirmation audit fields.
--   2. Prevents duplicate active/ready analyses for the same call/communication.
--   3. Adds public.call_ai_settings (is_enabled = FALSE by default).
--   4. Adds atomic RPCs:
--      - fn_claim_call_ai_batch
--      - fn_save_call_ai_intermediate
--      - fn_complete_call_ai_analysis
-- =============================================================================

BEGIN;

ALTER TABLE public.call_ai_analyses
    ADD COLUMN IF NOT EXISTS external_call_id VARCHAR(255),
    ADD COLUMN IF NOT EXISTS project_id BIGINT REFERENCES public.projects(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS requested_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_attempts INT NOT NULL DEFAULT 3,
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS lease_token TEXT,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS locked_by TEXT,
    ADD COLUMN IF NOT EXISTS error_code VARCHAR(64),
    ADD COLUMN IF NOT EXISTS error_kind VARCHAR(24),
    ADD COLUMN IF NOT EXISTS provider_request_id VARCHAR(255),
    ADD COLUMN IF NOT EXISTS transcript_text TEXT,
    ADD COLUMN IF NOT EXISTS transcript_segments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS needs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS uncertainties_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS audio_meta_json JSONB,
    ADD COLUMN IF NOT EXISTS result_payload_json JSONB,
    ADD COLUMN IF NOT EXISTS ai_completed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS confirmed_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_call_ai_queue_claim
    ON public.call_ai_analyses(status, next_retry_at, lease_expires_at)
    WHERE status IN ('QUEUED', 'PROCESSING');

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_ai_active_external_call
    ON public.call_ai_analyses(lead_id, external_call_id)
    WHERE external_call_id IS NOT NULL AND status IN ('QUEUED', 'PROCESSING', 'READY');

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_ai_active_communication
    ON public.call_ai_analyses(lead_id, communication_id)
    WHERE communication_id IS NOT NULL AND status IN ('QUEUED', 'PROCESSING', 'READY');

CREATE TABLE IF NOT EXISTS public.call_ai_settings (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    batch_size INT NOT NULL DEFAULT 5,
    lease_seconds INT NOT NULL DEFAULT 180,
    max_attempts INT NOT NULL DEFAULT 3,
    last_run_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_error TEXT,
    updated_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.call_ai_settings (id, is_enabled)
VALUES (1, FALSE)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.call_ai_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS call_ai_settings_service_role ON public.call_ai_settings;
CREATE POLICY call_ai_settings_service_role ON public.call_ai_settings
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

REVOKE ALL ON TABLE public.call_ai_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.call_ai_settings TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.fn_claim_call_ai_batch(
    p_worker_id TEXT,
    p_batch_size INT DEFAULT 5,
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
        LIMIT GREATEST(1, LEAST(COALESCE(p_batch_size, 5), 50))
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

CREATE OR REPLACE FUNCTION public.fn_save_call_ai_intermediate(
    p_analysis_id BIGINT,
    p_lease_token TEXT,
    p_model_name TEXT,
    p_provider_request_id TEXT,
    p_audio_meta JSONB,
    p_result_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_row public.call_ai_analyses%ROWTYPE;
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

    UPDATE public.call_ai_analyses
    SET
        model_name = COALESCE(p_model_name, model_name),
        provider_request_id = COALESCE(p_provider_request_id, provider_request_id),
        audio_meta_json = COALESCE(p_audio_meta, audio_meta_json),
        result_payload_json = p_result_payload,
        ai_completed_at = COALESCE(ai_completed_at, NOW()),
        updated_at = NOW()
    WHERE id = p_analysis_id;

    RETURN jsonb_build_object('ok', true);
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
    ELSIF p_outcome = 'RETRY' AND v_row.attempt_count < v_row.max_attempts THEN
        v_backoff := GREATEST(5, COALESCE((p_data->>'backoff_seconds')::INT, 30 * v_row.attempt_count));
        UPDATE public.call_ai_analyses
        SET
            status = 'QUEUED',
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

REVOKE ALL ON FUNCTION public.fn_claim_call_ai_batch(TEXT, INT, INT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_claim_call_ai_batch(TEXT, INT, INT, BOOLEAN) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_save_call_ai_intermediate(BIGINT, TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_save_call_ai_intermediate(BIGINT, TEXT, TEXT, TEXT, JSONB, JSONB) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_complete_call_ai_analysis(BIGINT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_complete_call_ai_analysis(BIGINT, TEXT, TEXT, JSONB) TO service_role, postgres;

COMMIT;
