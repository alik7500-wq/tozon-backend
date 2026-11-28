-- =============================================================================
-- Migration 075: GAP-04 Contact Duplicate Preview & Safe Atomic Merge
-- Description:
--   1. Extends public.contacts with version, status ('ACTIVE'/'MERGED'),
--      merged_into_contact_id, merged_at, merged_by_user_id.
--   2. Scopes uq_contacts_instagram_identity to ACTIVE contacts so MERGED
--      alias contacts preserve their historical Instagram identity without
--      blocking primary contact linkage when primary had no IG identity.
--   3. Creates public.contact_merge_audit with RLS & service_role-only grants.
--   4. Creates public.fn_merge_contacts_atomic(...) with deterministic lock
--      ordering, version/preview CAS, idempotency_key, non-destructive alias
--      preservation, and strict preservation of deals/payments/leads/IG state.
-- =============================================================================

BEGIN;

ALTER TABLE public.contacts
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'MERGED')),
    ADD COLUMN IF NOT EXISTS merged_into_contact_id BIGINT REFERENCES public.contacts(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS merged_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS merged_by_user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_contacts_status
    ON public.contacts(status, id);

CREATE INDEX IF NOT EXISTS idx_contacts_merged_into
    ON public.contacts(merged_into_contact_id)
    WHERE merged_into_contact_id IS NOT NULL;

DROP INDEX IF EXISTS public.uq_contacts_instagram_identity;
CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_instagram_identity
    ON public.contacts(organization_id, instagram_account_id, external_contact_id)
    WHERE status = 'ACTIVE'
      AND instagram_account_id IS NOT NULL
      AND external_contact_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.contact_merge_audit (
    id BIGSERIAL PRIMARY KEY,
    primary_contact_id BIGINT NOT NULL REFERENCES public.contacts(id),
    source_contact_id BIGINT NOT NULL REFERENCES public.contacts(id),
    actor_user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    idempotency_key VARCHAR(255) NOT NULL UNIQUE,
    primary_version_before INTEGER NOT NULL,
    source_version_before INTEGER NOT NULL,
    merged_fields_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    moved_lead_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    moved_comm_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    preview_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.contact_merge_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contact_merge_audit_service_role ON public.contact_merge_audit;
CREATE POLICY contact_merge_audit_service_role ON public.contact_merge_audit
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

REVOKE ALL ON TABLE public.contact_merge_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.contact_merge_audit TO service_role, postgres;

DO $$
BEGIN
    IF to_regclass('public.contact_merge_audit_id_seq') IS NOT NULL THEN
        REVOKE ALL ON SEQUENCE public.contact_merge_audit_id_seq FROM PUBLIC, anon, authenticated;
        GRANT USAGE, SELECT ON SEQUENCE public.contact_merge_audit_id_seq TO service_role, postgres;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_merge_contacts_atomic(
    p_primary_contact_id BIGINT,
    p_source_contact_id BIGINT,
    p_actor_user_id BIGINT,
    p_expected_primary_version INT,
    p_expected_source_version INT,
    p_idempotency_key TEXT,
    p_confirm BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing_audit public.contact_merge_audit%ROWTYPE;
    v_first_id BIGINT;
    v_second_id BIGINT;
    v_primary public.contacts%ROWTYPE;
    v_source public.contacts%ROWTYPE;
    v_new_phone TEXT;
    v_new_norm_phone TEXT;
    v_new_secondary_phone TEXT;
    v_new_ig_account TEXT;
    v_new_ig_contact TEXT;
    v_phone_conflict BOOLEAN := FALSE;
    v_ig_conflict BOOLEAN := FALSE;
    v_moved_leads BIGINT[];
    v_moved_comms BIGINT[];
    v_merged_fields JSONB;
    v_audit_id BIGINT;
BEGIN
    IF p_confirm IS NOT TRUE THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'CONFIRMATION_REQUIRED',
            'message', 'Требуется явное подтверждение объединения после предпросмотра'
        );
    END IF;

    IF p_primary_contact_id IS NULL OR p_source_contact_id IS NULL OR p_primary_contact_id = p_source_contact_id THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'INVALID_CONTACTS',
            'message', 'Необходимо указать два разных контакта'
        );
    END IF;

    IF NULLIF(BTRIM(COALESCE(p_idempotency_key, '')), '') IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'IDEMPOTENCY_KEY_REQUIRED',
            'message', 'Требуется ключ идемпотентности'
        );
    END IF;

    SELECT * INTO v_existing_audit
    FROM public.contact_merge_audit
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing_audit.primary_contact_id = p_primary_contact_id
           AND v_existing_audit.source_contact_id = p_source_contact_id THEN
            RETURN jsonb_build_object(
                'success', true,
                'status', 'ALREADY_MERGED',
                'idempotent_replay', true,
                'audit_id', v_existing_audit.id,
                'primary_contact_id', v_existing_audit.primary_contact_id,
                'source_contact_id', v_existing_audit.source_contact_id,
                'moved_leads_count', jsonb_array_length(v_existing_audit.moved_lead_ids),
                'moved_communications_count', jsonb_array_length(v_existing_audit.moved_comm_ids),
                'merged_fields', v_existing_audit.merged_fields_json
            );
        END IF;

        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'IDEMPOTENCY_CONFLICT',
            'message', 'Ключ идемпотентности уже использован для другой пары контактов'
        );
    END IF;

    -- Deterministic lock order by ascending contact id to prevent deadlocks
    v_first_id := LEAST(p_primary_contact_id, p_source_contact_id);
    v_second_id := GREATEST(p_primary_contact_id, p_source_contact_id);

    PERFORM id FROM public.contacts WHERE id = v_first_id FOR UPDATE;
    PERFORM id FROM public.contacts WHERE id = v_second_id FOR UPDATE;

    SELECT * INTO v_primary FROM public.contacts WHERE id = p_primary_contact_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'CONTACT_NOT_FOUND',
            'message', 'Основной контакт не найден'
        );
    END IF;

    SELECT * INTO v_source FROM public.contacts WHERE id = p_source_contact_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'CONTACT_NOT_FOUND',
            'message', 'Присоединяемый контакт не найден'
        );
    END IF;

    IF v_primary.status <> 'ACTIVE' OR v_source.status <> 'ACTIVE' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'CONTACT_ALREADY_MERGED',
            'message', 'Один из контактов уже объединён'
        );
    END IF;

    IF v_primary.version IS DISTINCT FROM p_expected_primary_version
       OR v_source.version IS DISTINCT FROM p_expected_source_version THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'STALE_PREVIEW',
            'message', 'Предпросмотр устарел: данные контактов изменились',
            'current_primary_version', v_primary.version,
            'current_source_version', v_source.version
        );
    END IF;

    -- Non-destructive field merge: never overwrite non-empty primary values or conflicting IG identity
    v_new_phone := COALESCE(NULLIF(BTRIM(v_primary.phone), ''), NULLIF(BTRIM(v_source.phone), ''));
    v_new_norm_phone := COALESCE(NULLIF(BTRIM(v_primary.normalized_phone), ''), NULLIF(BTRIM(v_source.normalized_phone), ''));
    v_new_secondary_phone := NULLIF(BTRIM(v_primary.secondary_phone), '');

    IF NULLIF(BTRIM(v_primary.normalized_phone), '') IS NOT NULL
       AND NULLIF(BTRIM(v_source.normalized_phone), '') IS NOT NULL
       AND v_primary.normalized_phone <> v_source.normalized_phone THEN
        v_phone_conflict := TRUE;
        IF v_new_secondary_phone IS NULL THEN
            v_new_secondary_phone := NULLIF(BTRIM(v_source.phone), '');
        END IF;
    ELSIF v_new_secondary_phone IS NULL THEN
        v_new_secondary_phone := NULLIF(BTRIM(v_source.secondary_phone), '');
    END IF;

    IF NULLIF(BTRIM(v_primary.instagram_account_id), '') IS NULL
       AND NULLIF(BTRIM(v_primary.external_contact_id), '') IS NULL
       AND NULLIF(BTRIM(v_source.instagram_account_id), '') IS NOT NULL
       AND NULLIF(BTRIM(v_source.external_contact_id), '') IS NOT NULL THEN
        v_new_ig_account := v_source.instagram_account_id;
        v_new_ig_contact := v_source.external_contact_id;
    ELSE
        v_new_ig_account := v_primary.instagram_account_id;
        v_new_ig_contact := v_primary.external_contact_id;
        IF NULLIF(BTRIM(v_primary.external_contact_id), '') IS NOT NULL
           AND NULLIF(BTRIM(v_source.external_contact_id), '') IS NOT NULL
           AND (v_primary.instagram_account_id IS DISTINCT FROM v_source.instagram_account_id
                OR v_primary.external_contact_id IS DISTINCT FROM v_source.external_contact_id) THEN
            v_ig_conflict := TRUE;
        END IF;
    END IF;

    -- Mark source as MERGED alias first so ACTIVE unique IG index allows copying IG identity to primary when primary had none
    UPDATE public.contacts
    SET status = 'MERGED',
        merged_into_contact_id = p_primary_contact_id,
        merged_at = NOW(),
        merged_by_user_id = p_actor_user_id,
        version = version + 1,
        updated_at = NOW()
    WHERE id = p_source_contact_id;

    UPDATE public.contacts
    SET phone = v_new_phone,
        normalized_phone = v_new_norm_phone,
        secondary_phone = v_new_secondary_phone,
        instagram_account_id = v_new_ig_account,
        external_contact_id = v_new_ig_contact,
        version = version + 1,
        updated_at = NOW()
    WHERE id = p_primary_contact_id;

    -- Re-link leads and communications without altering lead stage, status, SLA, owner, deals, or payments
    WITH moved AS (
        UPDATE public.leads
        SET contact_id = p_primary_contact_id
        WHERE contact_id = p_source_contact_id
        RETURNING id
    )
    SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::BIGINT[]) INTO v_moved_leads FROM moved;

    WITH moved_c AS (
        UPDATE public.lead_communications
        SET contact_id = p_primary_contact_id
        WHERE contact_id = p_source_contact_id
        RETURNING id
    )
    SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::BIGINT[]) INTO v_moved_comms FROM moved_c;

    v_merged_fields := jsonb_build_object(
        'phone_copied', (NULLIF(BTRIM(v_primary.phone), '') IS NULL AND v_new_phone IS NOT NULL),
        'secondary_phone_updated', (v_primary.secondary_phone IS DISTINCT FROM v_new_secondary_phone),
        'instagram_copied', (v_primary.external_contact_id IS NULL AND v_new_ig_contact IS NOT NULL),
        'phone_conflict_preserved', v_phone_conflict,
        'instagram_conflict_preserved', v_ig_conflict
    );

    INSERT INTO public.contact_merge_audit (
        primary_contact_id,
        source_contact_id,
        actor_user_id,
        idempotency_key,
        primary_version_before,
        source_version_before,
        merged_fields_json,
        moved_lead_ids,
        moved_comm_ids,
        preview_snapshot_json
    ) VALUES (
        p_primary_contact_id,
        p_source_contact_id,
        p_actor_user_id,
        p_idempotency_key,
        v_primary.version,
        v_source.version,
        v_merged_fields,
        to_jsonb(v_moved_leads),
        to_jsonb(v_moved_comms),
        jsonb_build_object(
            'primary_before', to_jsonb(v_primary),
            'source_before', to_jsonb(v_source)
        )
    )
    RETURNING id INTO v_audit_id;

    RETURN jsonb_build_object(
        'success', true,
        'status', 'MERGED',
        'idempotent_replay', false,
        'audit_id', v_audit_id,
        'primary_contact_id', p_primary_contact_id,
        'source_contact_id', p_source_contact_id,
        'primary_version', v_primary.version + 1,
        'source_version', v_source.version + 1,
        'moved_leads_count', COALESCE(array_length(v_moved_leads, 1), 0),
        'moved_communications_count', COALESCE(array_length(v_moved_comms, 1), 0),
        'merged_fields', v_merged_fields
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN) TO service_role, postgres;

COMMIT;
