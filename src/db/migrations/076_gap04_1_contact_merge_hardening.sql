-- =============================================================================
-- Migration 076: GAP-04.1 Contact Merge Security, Concurrency Idempotency & Alias Resolution
-- Description:
--   1. Adds request_fingerprint to public.contact_merge_audit for strict
--      idempotency conflict detection.
--   2. Hardens public.fn_merge_contacts_atomic(...) to:
--      - serialize concurrent identical idempotency_key calls via pg_advisory_xact_lock;
--      - re-verify actor active status, role ('ADMIN'/'DIRECTOR'), same organization_id,
--        and project access over locked leads & user_project_access inside the TX;
--      - reject unlinked contacts for restricted users without all_projects_access.
--   3. Adds public.fn_resolve_active_contact(...) to resolve old phone or
--      account-scoped Instagram identity through MERGED alias chains to the
--      current ACTIVE contact without creating duplicates or mutating IG send ops.
-- =============================================================================

BEGIN;

ALTER TABLE public.contact_merge_audit
    ADD COLUMN IF NOT EXISTS request_fingerprint TEXT NOT NULL DEFAULT '';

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
    v_fingerprint TEXT;
    v_existing_audit public.contact_merge_audit%ROWTYPE;
    v_actor RECORD;
    v_first_id BIGINT;
    v_second_id BIGINT;
    v_primary public.contacts%ROWTYPE;
    v_source public.contacts%ROWTYPE;
    v_total_leads INT := 0;
    v_out_of_scope_leads INT := 0;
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

    v_fingerprint := format(
        '%s:%s:%s:%s',
        p_primary_contact_id,
        p_source_contact_id,
        COALESCE(p_expected_primary_version::TEXT, 'null'),
        COALESCE(p_expected_source_version::TEXT, 'null')
    );

    -- Serialize concurrent requests sharing the same idempotency_key to prevent 23505 races
    PERFORM pg_advisory_xact_lock(hashtext('contact_merge_idem:' || p_idempotency_key));

    SELECT * INTO v_existing_audit
    FROM public.contact_merge_audit
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing_audit.request_fingerprint = v_fingerprint
           OR (
               v_existing_audit.request_fingerprint = ''
               AND v_existing_audit.primary_contact_id = p_primary_contact_id
               AND v_existing_audit.source_contact_id = p_source_contact_id
           ) THEN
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
            'message', 'Ключ идемпотентности уже использован для другой операции объединения'
        );
    END IF;

    -- Re-verify actor activity and role inside transaction
    SELECT id, role, is_active, COALESCE(all_projects_access, FALSE) AS all_projects_access
    INTO v_actor
    FROM public.users
    WHERE id = p_actor_user_id
    FOR SHARE;

    IF NOT FOUND OR v_actor.is_active IS DISTINCT FROM 1 OR v_actor.role NOT IN ('ADMIN', 'DIRECTOR') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'FORBIDDEN',
            'message', 'Исполнитель не активен или не имеет полномочий на объединение контактов'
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

    IF v_primary.organization_id IS DISTINCT FROM v_source.organization_id THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'ORGANIZATION_MISMATCH',
            'message', 'Нельзя объединять контакты разных организаций'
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

    -- Lock affected leads in deterministic order to prevent concurrent link/project changes
    PERFORM id
    FROM public.leads
    WHERE contact_id IN (p_primary_contact_id, p_source_contact_id)
    ORDER BY id
    FOR UPDATE;

    -- Re-verify project scope inside transaction under locks
    IF v_actor.all_projects_access IS NOT TRUE THEN
        PERFORM 1
        FROM public.user_project_access
        WHERE user_id = p_actor_user_id AND can_view IS TRUE
        FOR SHARE;

        SELECT COUNT(*)::INT
        INTO v_total_leads
        FROM public.leads
        WHERE contact_id IN (p_primary_contact_id, p_source_contact_id);

        SELECT COUNT(*)::INT
        INTO v_out_of_scope_leads
        FROM public.leads l
        WHERE l.contact_id IN (p_primary_contact_id, p_source_contact_id)
          AND (
              l.interested_project_id IS NULL
              OR NOT EXISTS (
                  SELECT 1
                  FROM public.user_project_access upa
                  WHERE upa.user_id = p_actor_user_id
                    AND upa.project_id = l.interested_project_id
                    AND upa.can_view IS TRUE
              )
          );

        IF v_total_leads = 0 OR v_out_of_scope_leads > 0 THEN
            RETURN jsonb_build_object(
                'success', false,
                'error_code', 'FORBIDDEN',
                'message', 'Недостаточно подтверждённых проектных прав для объединения этих контактов'
            );
        END IF;
    END IF;

    -- Non-destructive field merge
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
        request_fingerprint,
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
        v_fingerprint,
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

CREATE OR REPLACE FUNCTION public.fn_resolve_active_contact(
    p_organization_id BIGINT,
    p_normalized_phone TEXT DEFAULT NULL,
    p_instagram_account_id TEXT DEFAULT NULL,
    p_external_contact_id TEXT DEFAULT NULL
)
RETURNS public.contacts
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_start_id BIGINT;
    v_resolved public.contacts%ROWTYPE;
BEGIN
    IF NULLIF(BTRIM(COALESCE(p_instagram_account_id, '')), '') IS NOT NULL
       AND NULLIF(BTRIM(COALESCE(p_external_contact_id, '')), '') IS NOT NULL THEN
        SELECT id INTO v_start_id
        FROM public.contacts
        WHERE organization_id = p_organization_id
          AND instagram_account_id = p_instagram_account_id
          AND external_contact_id = p_external_contact_id
        ORDER BY (status = 'ACTIVE') DESC, id DESC
        LIMIT 1;
    END IF;

    IF v_start_id IS NULL AND NULLIF(BTRIM(COALESCE(p_normalized_phone, '')), '') IS NOT NULL THEN
        SELECT id INTO v_start_id
        FROM public.contacts
        WHERE organization_id = p_organization_id
          AND normalized_phone = p_normalized_phone
        ORDER BY (status = 'ACTIVE') DESC, id DESC
        LIMIT 1;
    END IF;

    IF v_start_id IS NULL THEN
        RETURN NULL;
    END IF;

    WITH RECURSIVE chain AS (
        SELECT c.id, c.status, c.merged_into_contact_id, ARRAY[c.id] AS visited, 0 AS depth
        FROM public.contacts c
        WHERE c.id = v_start_id
        UNION ALL
        SELECT nxt.id, nxt.status, nxt.merged_into_contact_id, ch.visited || nxt.id, ch.depth + 1
        FROM chain ch
        JOIN public.contacts nxt ON nxt.id = ch.merged_into_contact_id
        WHERE ch.status = 'MERGED'
          AND ch.merged_into_contact_id IS NOT NULL
          AND NOT (nxt.id = ANY(ch.visited))
          AND ch.depth < 20
    )
    SELECT c.* INTO v_resolved
    FROM chain ch
    JOIN public.contacts c ON c.id = ch.id
    WHERE c.status = 'ACTIVE'
    ORDER BY ch.depth ASC
    LIMIT 1;

    RETURN v_resolved;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_resolve_active_contact(BIGINT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_active_contact(BIGINT, TEXT, TEXT, TEXT) TO service_role, postgres;

COMMIT;
