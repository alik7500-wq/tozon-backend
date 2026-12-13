import { scrubSecretsAndPii } from './leadAds.config.js';
import { MarketingApiError } from '../errors/marketingErrors.js';

/**
 * PostgreSQL / PGlite Repository for M04.1 Lead Channel Bindings,
 * Idempotent Ingest Queue (with atomic FOR UPDATE SKIP LOCKED leases & DLQ),
 * and Append-Only Lead Touchpoints.
 */
export class LeadQueueRepository {
  constructor(pgClient) {
    if (!pgClient || typeof pgClient.query !== 'function') {
      throw new Error('LeadQueueRepository requires a valid PostgreSQL/PGlite client');
    }
    this._pg = pgClient;
  }

  /**
   * Resolves an active channel binding strictly by (channelType, metaPageId, metaFormId).
   * Priority: exact (page_id + form_id) first, then page-wide fallback (page_id + form_id IS NULL).
   * Returns { status: 'MATCHED'|'NOT_FOUND'|'AMBIGUOUS', binding }
   */
  async resolveActiveBinding({ channelType = 'META_LEAD_ADS', metaPageId, metaFormId = null }) {
    const res = await this._pg.query(
      `SELECT id, organization_id, project_id, channel_type, meta_page_id, meta_ad_account_id,
              meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active
       FROM public.mkt_lead_channel_bindings
       WHERE channel_type = $1
         AND meta_page_id = $2
         AND is_active = TRUE
         AND (meta_form_id = $3 OR meta_form_id IS NULL)
       ORDER BY (meta_form_id IS NOT NULL) DESC, created_at ASC`,
      [channelType, String(metaPageId), metaFormId ? String(metaFormId) : null],
    );

    const rows = res.rows || [];
    if (rows.length === 0) {
      return { status: 'NOT_FOUND', binding: null };
    }
    const exactFormMatches = rows.filter(r => metaFormId && r.meta_form_id === String(metaFormId));
    if (exactFormMatches.length === 1) {
      return { status: 'MATCHED', binding: exactFormMatches[0] };
    }
    if (exactFormMatches.length > 1) {
      return { status: 'AMBIGUOUS', binding: null };
    }
    const defaultMatches = rows.filter(r => r.meta_form_id === null);
    if (defaultMatches.length === 1) {
      return { status: 'MATCHED', binding: defaultMatches[0] };
    }
    return { status: 'AMBIGUOUS', binding: null };
  }

  /**
   * Atomically enqueues an incoming lead event with DB-level technical deduplication
   * via UNIQUE (external_source, external_lead_id).
   */
  async enqueueEvent({
    bindingId = null,
    projectId = null,
    externalSource = 'META_LEAD_ADS',
    externalLeadId,
    metaPageId = null,
    metaAdAccountId = null,
    metaFormId = null,
    metaAdId = null,
    metaAdsetId = null,
    metaCampaignId = null,
    status = 'RECEIVED',
    maxAttempts = 5,
    quarantineReason = null,
    sanitizedPayload = {},
  }) {
    const historyEntry = [{
      at: new Date().toISOString(),
      event: status === 'QUARANTINED' ? 'ENQUEUED_QUARANTINED' : 'ENQUEUED',
      reason: quarantineReason || null,
    }];

    const res = await this._pg.query(
      `INSERT INTO public.mkt_lead_ingest_queue (
         binding_id, project_id, external_source, external_lead_id,
         meta_page_id, meta_ad_account_id, meta_form_id,
         meta_ad_id, meta_adset_id, meta_campaign_id,
         status, max_attempts, quarantine_reason,
         sanitized_payload, processing_history
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb)
       ON CONFLICT (external_source, external_lead_id) DO NOTHING
       RETURNING *`,
      [
        bindingId,
        projectId,
        externalSource,
        String(externalLeadId),
        metaPageId ? String(metaPageId) : null,
        metaAdAccountId ? String(metaAdAccountId) : null,
        metaFormId ? String(metaFormId) : null,
        metaAdId ? String(metaAdId) : null,
        metaAdsetId ? String(metaAdsetId) : null,
        metaCampaignId ? String(metaCampaignId) : null,
        status,
        maxAttempts,
        quarantineReason,
        JSON.stringify(sanitizedPayload || {}),
        JSON.stringify(historyEntry),
      ],
    );

    if (res.rows.length === 0) {
      return { inserted: false, duplicate: true, event: null };
    }
    return { inserted: true, duplicate: false, event: res.rows[0] };
  }

  /**
   * Atomically claims the next eligible job using FOR UPDATE SKIP LOCKED so
   * parallel workers can NEVER pick up the same queue item.
   */
  async claimNextJob({ workerId, leaseSeconds = 60 }) {
    const res = await this._pg.query(
      `WITH candidate AS (
         SELECT id
         FROM public.mkt_lead_ingest_queue
         WHERE status IN ('RECEIVED', 'RETRY_PENDING')
           AND next_retry_at <= NOW()
         ORDER BY received_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE public.mkt_lead_ingest_queue q
       SET status = 'PROCESSING',
           attempts = q.attempts + 1,
           locked_by = $1,
           locked_at = NOW(),
           lease_expires_at = NOW() + ($2 || ' seconds')::interval,
           updated_at = NOW(),
           processing_history = q.processing_history || jsonb_build_array(
             jsonb_build_object('at', NOW(), 'event', 'CLAIMED', 'workerId', $1::text, 'attempt', q.attempts + 1)
           )
       FROM candidate
       WHERE q.id = candidate.id
       RETURNING q.*`,
      [String(workerId), String(leaseSeconds)],
    );
    return res.rows[0] || null;
  }

  /**
   * Reclaims stuck PROCESSING jobs whose lease has expired.
   */
  async recoverStuckJobs() {
    const res = await this._pg.query(
      `UPDATE public.mkt_lead_ingest_queue
       SET status = CASE WHEN attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'RETRY_PENDING' END,
           dlq_reason = CASE WHEN attempts >= max_attempts THEN 'STALE_LEASE_MAX_ATTEMPTS' ELSE dlq_reason END,
           locked_by = NULL,
           locked_at = NULL,
           lease_expires_at = NULL,
           next_retry_at = NOW(),
           updated_at = NOW(),
           processing_history = processing_history || jsonb_build_array(
             jsonb_build_object('at', NOW(), 'event', 'STALE_LEASE_RECOVERED')
           )
       WHERE status = 'PROCESSING'
         AND lease_expires_at < NOW()
       RETURNING id, status, attempts`,
    );
    return res.rows || [];
  }

  async markCompleted(eventId, { workerId, expectedAttempt = null, metaCampaignId = null, metaAdsetId = null, metaAdId = null } = {}) {
    const res = await this._pg.query(
      `UPDATE public.mkt_lead_ingest_queue
       SET status = 'COMPLETED',
           meta_campaign_id = COALESCE($2, meta_campaign_id),
           meta_adset_id = COALESCE($3, meta_adset_id),
           meta_ad_id = COALESCE($4, meta_ad_id),
           locked_by = NULL,
           locked_at = NULL,
           lease_expires_at = NULL,
           completed_at = NOW(),
           updated_at = NOW(),
           processing_history = processing_history || jsonb_build_array(
             jsonb_build_object('at', NOW(), 'event', 'COMPLETED', 'workerId', $5::text)
           )
       WHERE id = $1
         AND status = 'PROCESSING'
         AND locked_by = $5::text
         AND ($6::integer IS NULL OR attempts = $6::integer)
       RETURNING *`,
      [eventId, metaCampaignId, metaAdsetId, metaAdId, String(workerId || 'worker'), expectedAttempt],
    );
    return res.rows[0] || null;
  }

  async markRetryOrDeadLetter(eventId, {
    workerId,
    expectedAttempt = null,
    errorCode,
    errorMessage,
    retryable = true,
    backoffSeconds = 30,
    knownSecrets = [],
  }) {
    const safeMsg = scrubSecretsAndPii(errorMessage || errorCode || 'PROCESSING_ERROR', knownSecrets).slice(0, 500);
    const res = await this._pg.query(
      `UPDATE public.mkt_lead_ingest_queue
       SET status = CASE WHEN $2::boolean = FALSE OR attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'RETRY_PENDING' END,
           dlq_reason = CASE WHEN $2::boolean = FALSE THEN $3 WHEN attempts >= max_attempts THEN 'MAX_ATTEMPTS_EXCEEDED' ELSE dlq_reason END,
           first_error_at = COALESCE(first_error_at, NOW()),
           last_error_at = NOW(),
           last_error_code = $3,
           last_error_message = $4,
           next_retry_at = NOW() + ($5 || ' seconds')::interval,
           locked_by = NULL,
           locked_at = NULL,
           lease_expires_at = NULL,
           updated_at = NOW(),
           processing_history = processing_history || jsonb_build_array(
             jsonb_build_object('at', NOW(), 'event', CASE WHEN $2::boolean = FALSE OR attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'RETRY_SCHEDULED' END, 'workerId', $6::text, 'errorCode', $3::text)
           )
       WHERE id = $1
         AND status = 'PROCESSING'
         AND locked_by = $6::text
         AND ($7::integer IS NULL OR attempts = $7::integer)
       RETURNING *`,
      [eventId, Boolean(retryable), String(errorCode || 'ERROR'), safeMsg, String(backoffSeconds), String(workerId || 'worker'), expectedAttempt],
    );
    return res.rows[0] || null;
  }

  /**
   * Safe manual replay of a DEAD_LETTER or QUARANTINED event (re-resolves binding if quarantined).
   */
  async replayEvent(eventId, { actorId, bindingId = null, projectId = null }) {
    const res = await this._pg.query(
      `UPDATE public.mkt_lead_ingest_queue
       SET status = 'RETRY_PENDING',
           binding_id = COALESCE($2, binding_id),
           project_id = COALESCE($3, project_id),
           attempts = 0,
           dlq_reason = NULL,
           quarantine_reason = NULL,
           next_retry_at = NOW(),
           locked_by = NULL,
           locked_at = NULL,
           lease_expires_at = NULL,
           updated_at = NOW(),
           processing_history = processing_history || jsonb_build_array(
             jsonb_build_object('at', NOW(), 'event', 'MANUAL_REPLAY', 'actorId', $4::bigint)
           )
       WHERE id = $1 AND status IN ('DEAD_LETTER', 'QUARANTINED')
       RETURNING *`,
      [eventId, bindingId, projectId, actorId ?? null],
    );
    return res.rows[0] || null;
  }

  /**
   * Records an immutable touchpoint (ON CONFLICT DO NOTHING for idempotency).
   */
  async recordTouchpoint({
    projectId,
    crmLeadId = null,
    contactId = null,
    queueEventId = null,
    externalSource = 'META_LEAD_ADS',
    externalLeadId,
    sourceCode = 'FACEBOOK_LEAD_ADS',
    medium = 'paid_social',
    metaPageId = null,
    metaAdAccountId = null,
    campaignId = null,
    adsetId = null,
    adId = null,
    formId = null,
    leadgenId = null,
    utmSource = null,
    utmMedium = null,
    utmCampaign = null,
    utmContent = null,
    utmTerm = null,
    isFirstTouch = true,
    maskedContactPreview = null,
    externalCreatedAt = null,
  }) {
    const res = await this._pg.query(
      `INSERT INTO public.mkt_lead_touchpoints (
         project_id, crm_lead_id, contact_id, queue_event_id,
         external_source, external_lead_id, source_code, medium,
         meta_page_id, meta_ad_account_id, campaign_id, adset_id, ad_id, form_id, leadgen_id,
         utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         is_first_touch, masked_contact_preview, external_created_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
       ON CONFLICT (external_source, external_lead_id) DO NOTHING
       RETURNING *`,
      [
        projectId,
        crmLeadId,
        contactId,
        queueEventId,
        externalSource,
        String(externalLeadId),
        sourceCode,
        medium,
        metaPageId,
        metaAdAccountId,
        campaignId,
        adsetId,
        adId,
        formId,
        leadgenId,
        utmSource,
        utmMedium,
        utmCampaign,
        utmContent,
        utmTerm,
        Boolean(isFirstTouch),
        maskedContactPreview,
        externalCreatedAt,
      ],
    );
    return res.rows[0] || null;
  }

  async listQueue({ projectIds = null, statuses = null, limit = 50 } = {}) {
    const conditions = [];
    const params = [];
    if (Array.isArray(projectIds)) {
      if (projectIds.length === 0) return [];
      params.push(projectIds.map(Number));
      conditions.push(`project_id = ANY($${params.length}::bigint[])`);
    }
    if (Array.isArray(statuses) && statuses.length > 0) {
      params.push(statuses);
      conditions.push(`status = ANY($${params.length}::text[])`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit || 50))));
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await this._pg.query(
      `SELECT id, binding_id, project_id, external_source, external_lead_id,
              meta_page_id, meta_ad_account_id, meta_form_id, meta_ad_id, meta_adset_id, meta_campaign_id,
              status, attempts, max_attempts, next_retry_at,
              first_error_at, last_error_at, last_error_code, last_error_message,
              dlq_reason, quarantine_reason, received_at, completed_at
       FROM public.mkt_lead_ingest_queue
       ${where}
       ORDER BY received_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return res.rows || [];
  }

  /**
   * Inserts or updates a verified Page/Form -> Project binding (M04.3 / M04.4A) with conflict protection and audit log.
   */
  async upsertChannelBinding({
    projectId,
    channelType = 'META_LEAD_ADS',
    metaPageId,
    metaAdAccountId = null,
    metaFormId = null,
    authConfigRef = null,
    slaFirstContactMinutes = 15,
    isActive = true,
    actorId = null,
  }) {
    if (!projectId || !Number.isInteger(Number(projectId)) || Number(projectId) <= 0) {
      throw new MarketingApiError('Некорректный projectId для привязки рекламного канала', {
        code: 'MARKETING_BINDING_INVALID_PROJECT',
        statusCode: 400,
      });
    }
    if (!metaPageId || !String(metaPageId).trim()) {
      throw new MarketingApiError('Обязателен metaPageId для привязки рекламного канала', {
        code: 'MARKETING_BINDING_INVALID_PAGE',
        statusCode: 400,
      });
    }
    const sla = Math.max(1, Math.min(1440, Number(slaFirstContactMinutes || 15)));
    try {
      const res = await this._pg.query(
        `INSERT INTO public.mkt_lead_channel_bindings (
           project_id, channel_type, meta_page_id, meta_ad_account_id,
           meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, organization_id, project_id, channel_type, meta_page_id, meta_ad_account_id,
                   meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active, created_by, created_at, updated_at`,
        [
          Number(projectId),
          String(channelType),
          String(metaPageId).trim(),
          metaAdAccountId ? String(metaAdAccountId).trim() : null,
          metaFormId ? String(metaFormId).trim() : null,
          authConfigRef ? String(authConfigRef).trim() : null,
          sla,
          Boolean(isActive),
          actorId ?? null,
        ],
      );
      const created = res.rows[0] || null;
      if (created) {
        await this._recordBindingAudit({
          bindingId: created.id,
          projectId: Number(created.project_id),
          action: 'CREATED',
          actorId,
          changes: { meta_page_id: created.meta_page_id, meta_form_id: created.meta_form_id, is_active: created.is_active },
        });
      }
      return created;
    } catch (err) {
      if (err?.code === '23505') {
        throw new MarketingApiError(
          'Конфликт привязки: активная привязка для указанной страницы/формы уже существует',
          { code: 'MARKETING_BINDING_CONFLICT', statusCode: 409 },
        );
      }
      throw err;
    }
  }

  async listBindings({ projectIds = null, isActive = null, limit = 100 } = {}) {
    const conditions = [];
    const params = [];
    if (Array.isArray(projectIds)) {
      if (projectIds.length === 0) return [];
      params.push(projectIds.map(Number));
      conditions.push(`project_id = ANY($${params.length}::bigint[])`);
    }
    if (typeof isActive === 'boolean') {
      params.push(isActive);
      conditions.push(`is_active = $${params.length}`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit || 100))));
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await this._pg.query(
      `SELECT id, organization_id, project_id, channel_type, meta_page_id, meta_ad_account_id,
              meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active, created_by, created_at, updated_at
       FROM public.mkt_lead_channel_bindings
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return res.rows || [];
  }

  async getBindingById(bindingId) {
    const res = await this._pg.query(
      `SELECT id, organization_id, project_id, channel_type, meta_page_id, meta_ad_account_id,
              meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active, created_by, created_at, updated_at
       FROM public.mkt_lead_channel_bindings
       WHERE id = $1`,
      [bindingId],
    );
    return res.rows[0] || null;
  }

  async updateBinding(bindingId, { isActive = undefined, slaFirstContactMinutes = undefined, metaAdAccountId = undefined, authConfigRef = undefined, actorId = null } = {}) {
    const existing = await this.getBindingById(bindingId);
    if (!existing) {
      throw new MarketingApiError('Привязка рекламного канала не найдена', {
        code: 'MARKETING_BINDING_NOT_FOUND',
        statusCode: 404,
      });
    }
    const nextActive = typeof isActive === 'boolean' ? isActive : existing.is_active;
    const nextSla = slaFirstContactMinutes !== undefined
      ? Math.max(1, Math.min(1440, Number(slaFirstContactMinutes)))
      : existing.sla_first_contact_minutes;
    const nextAdAccount = metaAdAccountId !== undefined
      ? (metaAdAccountId ? String(metaAdAccountId).trim() : null)
      : existing.meta_ad_account_id;
    const nextAuthRef = authConfigRef !== undefined
      ? (authConfigRef ? String(authConfigRef).trim() : null)
      : existing.auth_config_ref;

    try {
      const res = await this._pg.query(
        `UPDATE public.mkt_lead_channel_bindings
         SET is_active = $2,
             sla_first_contact_minutes = $3,
             meta_ad_account_id = $4,
             auth_config_ref = $5,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, organization_id, project_id, channel_type, meta_page_id, meta_ad_account_id,
                   meta_form_id, auth_config_ref, sla_first_contact_minutes, is_active, created_by, created_at, updated_at`,
        [bindingId, nextActive, nextSla, nextAdAccount, nextAuthRef],
      );
      const updated = res.rows[0];
      const action = existing.is_active !== nextActive
        ? (nextActive ? 'ACTIVATED' : 'DEACTIVATED')
        : 'UPDATED';
      await this._recordBindingAudit({
        bindingId: updated.id,
        projectId: Number(updated.project_id),
        action,
        actorId,
        changes: {
          previous_is_active: existing.is_active,
          is_active: updated.is_active,
          sla_first_contact_minutes: updated.sla_first_contact_minutes,
        },
      });
      return updated;
    } catch (err) {
      if (err?.code === '23505') {
        throw new MarketingApiError(
          'Конфликт привязки: нельзя активировать дублирующую привязку для этой же страницы/формы',
          { code: 'MARKETING_BINDING_CONFLICT', statusCode: 409 },
        );
      }
      throw err;
    }
  }

  async _recordBindingAudit({ bindingId, projectId, action, actorId = null, changes = {} }) {
    try {
      await this._pg.query(
        `INSERT INTO public.mkt_lead_binding_audit_log (binding_id, project_id, action, actor_id, changes_json)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [bindingId, Number(projectId), String(action), actorId ?? null, JSON.stringify(changes || {})],
      );
    } catch (err) {
      if (err?.code === '42P01' || /mkt_lead_binding_audit_log/i.test(String(err?.message || ''))) {
        return;
      }
      throw err;
    }
  }

  async listBindingAuditLog(bindingId, { limit = 50 } = {}) {
    const res = await this._pg.query(
      `SELECT id, binding_id, project_id, action, actor_id, changes_json, created_at
       FROM public.mkt_lead_binding_audit_log
       WHERE binding_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [bindingId, Math.max(1, Math.min(200, Number(limit || 50)))],
    );
    return res.rows || [];
  }

  /**
   * Appends a normalized attempt/error record into mkt_lead_processing_attempts (M04.3).
   * Tolerates pre-089 test schemas cleanly without breaking older M04.1/M04.2 tests.
   */
  async recordProcessingAttempt({
    queueEventId,
    projectId = null,
    attemptNumber = 1,
    workerId = 'worker',
    outcome,
    errorCode = null,
    errorMessage = null,
    durationMs = null,
    knownSecrets = [],
  }) {
    const safeMsg = errorMessage
      ? scrubSecretsAndPii(errorMessage, knownSecrets).slice(0, 500)
      : null;
    try {
      const res = await this._pg.query(
        `INSERT INTO public.mkt_lead_processing_attempts (
           queue_event_id, project_id, attempt_number, worker_id,
           outcome, error_code, error_message, duration_ms
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          queueEventId,
          projectId !== null && projectId !== undefined ? Number(projectId) : null,
          Math.max(1, Number(attemptNumber || 1)),
          String(workerId || 'worker'),
          String(outcome),
          errorCode ? String(errorCode) : null,
          safeMsg,
          durationMs !== null && durationMs !== undefined ? Math.max(0, Math.round(Number(durationMs))) : null,
        ],
      );
      return res.rows[0] || null;
    } catch (err) {
      if (err?.code === '42P01' || /mkt_lead_processing_attempts/i.test(String(err?.message || ''))) {
        return null;
      }
      throw err;
    }
  }

  async listProcessingAttempts(queueEventId, { limit = 50 } = {}) {
    const res = await this._pg.query(
      `SELECT id, queue_event_id, project_id, attempt_number, worker_id,
              outcome, error_code, error_message, duration_ms, created_at
       FROM public.mkt_lead_processing_attempts
       WHERE queue_event_id = $1
       ORDER BY attempt_number ASC, created_at ASC
       LIMIT $2`,
      [queueEventId, Math.max(1, Math.min(200, Number(limit || 50)))],
    );
    return res.rows || [];
  }

  /**
   * Acquires a persistent PostgreSQL lease lock for Recovery Sync (resolves M04.2B tech debt).
   * Returns { acquired: true, checkpointIso } or { acquired: false }.
   */
  async acquireRecoveryLock({ projectId, metaPageId, metaFormId, workerId = 'recovery-sync', leaseSeconds = 120 }) {
    try {
      const res = await this._pg.query(
        `INSERT INTO public.mkt_lead_recovery_checkpoints (
           project_id, meta_page_id, meta_form_id,
           last_sync_started_at, locked_by, lease_expires_at, last_status, updated_at
         )
         VALUES ($1, $2, $3, NOW(), $4, NOW() + ($5 || ' seconds')::interval, 'RUNNING', NOW())
         ON CONFLICT (project_id, meta_page_id, meta_form_id)
         DO UPDATE SET
           last_sync_started_at = NOW(),
           locked_by = EXCLUDED.locked_by,
           lease_expires_at = EXCLUDED.lease_expires_at,
           last_status = 'RUNNING',
           updated_at = NOW()
         WHERE public.mkt_lead_recovery_checkpoints.locked_by IS NULL
            OR public.mkt_lead_recovery_checkpoints.lease_expires_at < NOW()
         RETURNING last_synced_lead_created_at`,
        [Number(projectId), String(metaPageId), String(metaFormId), String(workerId), String(leaseSeconds)],
      );
      if (res.rows.length === 0) {
        return { acquired: false, checkpointIso: null };
      }
      const ts = res.rows[0].last_synced_lead_created_at;
      return {
        acquired: true,
        checkpointIso: ts ? new Date(ts).toISOString() : null,
      };
    } catch (err) {
      if (err?.code === '42P01' || /mkt_lead_recovery_checkpoints/i.test(String(err?.message || ''))) {
        return { acquired: true, checkpointIso: null, fallbackInMemory: true };
      }
      throw err;
    }
  }

  async releaseRecoveryLock({
    projectId,
    metaPageId,
    metaFormId,
    workerId = 'recovery-sync',
    checkpointIso = null,
    status = 'SUCCEEDED',
    errorCode = null,
    errorMessage = null,
    knownSecrets = [],
  }) {
    const safeErr = errorMessage ? scrubSecretsAndPii(errorMessage, knownSecrets).slice(0, 500) : null;
    try {
      const res = await this._pg.query(
        `UPDATE public.mkt_lead_recovery_checkpoints
         SET last_synced_lead_created_at = COALESCE($5::timestamptz, last_synced_lead_created_at),
             last_sync_completed_at = NOW(),
             locked_by = NULL,
             lease_expires_at = NULL,
             last_status = $6,
             last_error_code = $7,
             last_error_message = $8,
             updated_at = NOW()
         WHERE project_id = $1
           AND meta_page_id = $2
           AND meta_form_id = $3
           AND locked_by = $4
         RETURNING *`,
        [
          Number(projectId),
          String(metaPageId),
          String(metaFormId),
          String(workerId),
          checkpointIso || null,
          String(status),
          errorCode ? String(errorCode) : null,
          safeErr,
        ],
      );
      return res.rows[0] || null;
    } catch (err) {
      if (err?.code === '42P01' || /mkt_lead_recovery_checkpoints/i.test(String(err?.message || ''))) {
        return null;
      }
      throw err;
    }
  }

  async getRecoveryCheckpoint({ projectId, metaPageId, metaFormId }) {
    try {
      const res = await this._pg.query(
        `SELECT last_synced_lead_created_at, last_status, last_sync_completed_at
         FROM public.mkt_lead_recovery_checkpoints
         WHERE project_id = $1 AND meta_page_id = $2 AND meta_form_id = $3`,
        [Number(projectId), String(metaPageId), String(metaFormId)],
      );
      const row = res.rows[0];
      if (!row || !row.last_synced_lead_created_at) return null;
      return new Date(row.last_synced_lead_created_at).toISOString();
    } catch (err) {
      if (err?.code === '42P01' || /mkt_lead_recovery_checkpoints/i.test(String(err?.message || ''))) {
        return null;
      }
      throw err;
    }
  }
}
