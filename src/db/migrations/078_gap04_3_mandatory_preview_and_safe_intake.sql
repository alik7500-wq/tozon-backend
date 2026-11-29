-- =============================================================================
-- Migration 078: GAP-04.3 Mandatory Preview Hash, Strict Idempotency & Safe Intake Resolution
-- Description:
--   1. Hardens fn_merge_contacts_atomic(...) to require non-empty
--      p_expected_preview_hash and strictly match request_fingerprint on replay
--      (no bypass by pair+version alone).
--   2. Adds fn_resolve_active_contact_result(...) and
--      fn_resolve_or_create_active_contact_result(...) with:
--      - per-(organization_id, normalized_phone) & per-(org, ig_account, ext_id)
--        pg_advisory_xact_lock serialization against concurrent duplicate creation;
--      - explicit AMBIGUOUS result when >1 distinct ACTIVE contact matches a phone;
--      - strict IG account isolation & MERGED alias chain resolution.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_merge_contacts_atomic(
    p_primary_contact_id BIGINT,
    p_source_contact_id BIGINT,
    p_actor_user_id BIGINT,
    p_expected_primary_version INT,
    p_expected_source_version INT,
    p_idempotency_key TEXT,
    p_confirm BOOLEAN DEFAULT FALSE,
    p_expected_preview_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_preview_hash TEXT;
    v_fingerprint TEXT;
    v_existing_audit public.contact_merge_audit%ROWTYPE;
    v_actor RECORD;
    v_first_id BIGINT;
    v_second_id BIGINT;
    v_primary public.contacts%ROWTYPE;
    v_source public.contacts%ROWTYPE;
    v_total_leads INT := 0;
    v_out_of_scope_leads INT := 0;
    v_current_preview_hash TEXT;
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

    v_preview_hash := NULLIF(BTRIM(COALESCE(p_expected_preview_hash, '')), '');
    IF v_preview_hash IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'PREVIEW_HASH_REQUIRED',
            'message', 'Требуется корректный expected_preview_hash из предпросмотра'
        );
    END IF;

    v_fingerprint := format(
        '%s:%s:%s:%s:%s',
        p_primary_contact_id,
        p_source_contact_id,
        COALESCE(p_expected_primary_version::TEXT, 'null'),
        COALESCE(p_expected_source_version::TEXT, 'null'),
        v_preview_hash
    );

    PERFORM pg_advisory_xact_lock(hashtext('contact_merge_idem:' || p_idempotency_key));

    -- 1. ALWAYS re-verify actor activity and role BEFORE any idempotent replay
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

    -- 2. Lock contacts & affected leads deterministically to check scope even on idempotent replay
    v_first_id := LEAST(p_primary_contact_id, p_source_contact_id);
    v_second_id := GREATEST(p_primary_contact_id, p_source_contact_id);

    PERFORM id FROM public.contacts WHERE id = v_first_id FOR UPDATE;
    PERFORM id FROM public.contacts WHERE id = v_second_id FOR UPDATE;

    PERFORM id
    FROM public.leads
    WHERE contact_id IN (p_primary_contact_id, p_source_contact_id)
    ORDER BY id
    FOR UPDATE;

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
                'message', 'Недостаточно подтверждённых проектных прав для доступа к этим контактам'
            );
        END IF;
    END IF;

    -- 3. Strict idempotency check: fingerprint (including preview_hash) must match exactly
    SELECT * INTO v_existing_audit
    FROM public.contact_merge_audit
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing_audit.request_fingerprint = v_fingerprint THEN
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
            'message', 'Ключ идемпотентности уже использован для другой операции или другого предпросмотра'
        );
    END IF;

    SELECT * INTO v_primary FROM public.contacts WHERE id = p_primary_contact_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'CONTACT_NOT_FOUND', 'message', 'Основной контакт не найден');
    END IF;

    SELECT * INTO v_source FROM public.contacts WHERE id = p_source_contact_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'CONTACT_NOT_FOUND', 'message', 'Присоединяемый контакт не найден');
    END IF;

    IF v_primary.organization_id IS DISTINCT FROM v_source.organization_id THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'ORGANIZATION_MISMATCH', 'message', 'Нельзя объединять контакты разных организаций');
    END IF;

    IF v_primary.status <> 'ACTIVE' OR v_source.status <> 'ACTIVE' THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'CONTACT_ALREADY_MERGED', 'message', 'Один из контактов уже объединён');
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

    v_current_preview_hash := public.fn_compute_contact_merge_preview_hash(p_primary_contact_id, p_source_contact_id);
    IF v_current_preview_hash IS DISTINCT FROM v_preview_hash THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'STALE_PREVIEW',
            'message', 'Предпросмотр устарел: изменились связанные лиды, проекты или коммуникации'
        );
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
            'preview_hash', v_current_preview_hash,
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

CREATE OR REPLACE FUNCTION public.fn_resolve_active_contact_result(
    p_organization_id BIGINT,
    p_normalized_phone TEXT DEFAULT NULL,
    p_instagram_account_id TEXT DEFAULT NULL,
    p_external_contact_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_start_ids BIGINT[];
    v_active_ids BIGINT[];
    v_resolved public.contacts%ROWTYPE;
BEGIN
    IF NULLIF(BTRIM(COALESCE(p_instagram_account_id, '')), '') IS NOT NULL
       AND NULLIF(BTRIM(COALESCE(p_external_contact_id, '')), '') IS NOT NULL THEN
        SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::BIGINT[])
        INTO v_start_ids
        FROM public.contacts
        WHERE organization_id = COALESCE(p_organization_id, 1)
          AND instagram_account_id = p_instagram_account_id
          AND external_contact_id = p_external_contact_id;
    END IF;

    IF COALESCE(array_length(v_start_ids, 1), 0) = 0
       AND NULLIF(BTRIM(COALESCE(p_normalized_phone, '')), '') IS NOT NULL THEN
        SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::BIGINT[])
        INTO v_start_ids
        FROM public.contacts
        WHERE organization_id = COALESCE(p_organization_id, 1)
          AND normalized_phone = p_normalized_phone;
    END IF;

    IF COALESCE(array_length(v_start_ids, 1), 0) = 0 THEN
        RETURN jsonb_build_object('status', 'NOT_FOUND', 'contact', NULL);
    END IF;

    WITH RECURSIVE chain AS (
        SELECT c.id AS start_id, c.id, c.status, c.merged_into_contact_id, ARRAY[c.id] AS visited, 0 AS depth
        FROM public.contacts c
        WHERE c.id = ANY(v_start_ids)
        UNION ALL
        SELECT ch.start_id, nxt.id, nxt.status, nxt.merged_into_contact_id, ch.visited || nxt.id, ch.depth + 1
        FROM chain ch
        JOIN public.contacts nxt ON nxt.id = ch.merged_into_contact_id
        WHERE ch.status = 'MERGED'
          AND ch.merged_into_contact_id IS NOT NULL
          AND NOT (nxt.id = ANY(ch.visited))
          AND ch.depth < 20
    )
    SELECT COALESCE(array_agg(DISTINCT id ORDER BY id), ARRAY[]::BIGINT[])
    INTO v_active_ids
    FROM chain
    WHERE status = 'ACTIVE';

    IF COALESCE(array_length(v_active_ids, 1), 0) = 0 THEN
        RETURN jsonb_build_object('status', 'NOT_FOUND', 'contact', NULL);
    END IF;

    IF array_length(v_active_ids, 1) > 1 THEN
        RETURN jsonb_build_object(
            'status', 'AMBIGUOUS',
            'candidate_ids', to_jsonb(v_active_ids),
            'contact', NULL
        );
    END IF;

    SELECT * INTO v_resolved FROM public.contacts WHERE id = v_active_ids[1];
    RETURN jsonb_build_object('status', 'RESOLVED', 'contact', to_jsonb(v_resolved));
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_resolve_or_create_active_contact_result(
    p_organization_id BIGINT,
    p_full_name TEXT DEFAULT 'Контакт',
    p_phone TEXT DEFAULT NULL,
    p_normalized_phone TEXT DEFAULT NULL,
    p_instagram_account_id TEXT DEFAULT NULL,
    p_external_contact_id TEXT DEFAULT NULL,
    p_source_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id BIGINT := COALESCE(p_organization_id, 1);
    v_norm_phone TEXT := NULLIF(BTRIM(COALESCE(p_normalized_phone, '')), '');
    v_ig_acc TEXT := NULLIF(BTRIM(COALESCE(p_instagram_account_id, '')), '');
    v_ig_ext TEXT := NULLIF(BTRIM(COALESCE(p_external_contact_id, '')), '');
    v_res JSONB;
    v_contact public.contacts%ROWTYPE;
BEGIN
    IF v_ig_acc IS NOT NULL AND v_ig_ext IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('contact_ig:' || v_org_id::TEXT || ':' || v_ig_acc || ':' || v_ig_ext));
    END IF;
    IF v_norm_phone IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('contact_phone:' || v_org_id::TEXT || ':' || v_norm_phone));
    END IF;

    v_res := public.fn_resolve_active_contact_result(v_org_id, v_norm_phone, v_ig_acc, v_ig_ext);
    IF v_res->>'status' IN ('RESOLVED', 'AMBIGUOUS') THEN
        RETURN v_res;
    END IF;

    INSERT INTO public.contacts (
        organization_id,
        full_name,
        phone,
        normalized_phone,
        instagram_account_id,
        external_contact_id,
        source_code,
        status,
        version
    ) VALUES (
        v_org_id,
        COALESCE(NULLIF(BTRIM(p_full_name), ''), 'Контакт'),
        NULLIF(BTRIM(p_phone), ''),
        v_norm_phone,
        v_ig_acc,
        v_ig_ext,
        NULLIF(BTRIM(p_source_code), ''),
        'ACTIVE',
        1
    )
    ON CONFLICT (organization_id, instagram_account_id, external_contact_id)
        WHERE status = 'ACTIVE' AND instagram_account_id IS NOT NULL AND external_contact_id IS NOT NULL
    DO UPDATE SET updated_at = NOW()
    RETURNING * INTO v_contact;

    RETURN jsonb_build_object('status', 'CREATED', 'contact', to_jsonb(v_contact));
END;
$$;

REVOKE ALL ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_merge_contacts_atomic(BIGINT, BIGINT, BIGINT, INT, INT, TEXT, BOOLEAN, TEXT) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_resolve_active_contact_result(BIGINT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_active_contact_result(BIGINT, TEXT, TEXT, TEXT) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.fn_resolve_or_create_active_contact_result(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_or_create_active_contact_result(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role, postgres;

COMMIT;
