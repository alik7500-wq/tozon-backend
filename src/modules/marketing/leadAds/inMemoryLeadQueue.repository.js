import { randomUUID } from 'node:crypto';
import { scrubSecretsAndPii } from './leadAds.config.js';

/**
 * Lightweight, zero-WASM ephemeral in-memory LeadQueueRepository for Render Free Tier (<=512 MiB)
 * Webhook Sandbox verification (M04.2.1).
 *
 * Implements the exact same interface as LeadQueueRepository (Postgres/PGlite):
 * - Channel bindings routing (exact page+form -> page default -> NOT_FOUND/AMBIGUOUS)
 * - Technical deduplication by (external_source, external_lead_id)
 * - Atomic claim with lease & fencing token (locked_by + attempts)
 * - Stale lease recovery, exponential backoff, DEAD_LETTER, QUARANTINED, manual replay
 * - Append-only touchpoints
 *
 * IMPORTANT: Ephemeral in-memory storage ONLY — state is cleared on server restart/spin-down.
 * NEVER claim this as persistent storage for Production.
 */
export class InMemoryLeadQueueRepository {
  constructor({ maxQueueEntries = 5000 } = {}) {
    this._maxQueueEntries = maxQueueEntries;
    this._bindings = [];
    this._queueById = new Map();
    this._queueDedupKeys = new Set();
    this._touchpointsByKey = new Map();
  }

  async addBinding({
    projectId,
    channelType = 'META_LEAD_ADS',
    metaPageId,
    metaAdAccountId = null,
    metaFormId = null,
    authConfigRef = null,
    slaFirstContactMinutes = 15,
    isActive = true,
  }) {
    if (String(authConfigRef || '').toLowerCase().includes('poputki')) {
      throw new Error('POPUTKI.ONLINE is strictly excluded from TOZON AI Marketing');
    }
    const existing = this._bindings.find(
      b => b.is_active === true
        && b.channel_type === channelType
        && b.meta_page_id === String(metaPageId)
        && (b.meta_form_id || null) === (metaFormId ? String(metaFormId) : null),
    );
    if (existing && isActive) {
      return existing;
    }
    const record = {
      id: randomUUID(),
      organization_id: 1,
      project_id: Number(projectId),
      channel_type: channelType,
      meta_page_id: String(metaPageId),
      meta_ad_account_id: metaAdAccountId ? String(metaAdAccountId) : null,
      meta_form_id: metaFormId ? String(metaFormId) : null,
      auth_config_ref: authConfigRef,
      sla_first_contact_minutes: Number(slaFirstContactMinutes || 15),
      is_active: Boolean(isActive),
      created_at: new Date().toISOString(),
    };
    this._bindings.push(record);
    return record;
  }

  async resolveActiveBinding({ channelType = 'META_LEAD_ADS', metaPageId, metaFormId = null }) {
    const matches = this._bindings.filter(
      b => b.channel_type === channelType
        && b.meta_page_id === String(metaPageId)
        && b.is_active === true
        && (b.meta_form_id === (metaFormId ? String(metaFormId) : null) || b.meta_form_id === null),
    );
    if (matches.length === 0) return { status: 'NOT_FOUND', binding: null };

    const exact = matches.filter(b => metaFormId && b.meta_form_id === String(metaFormId));
    if (exact.length === 1) return { status: 'MATCHED', binding: exact[0] };
    if (exact.length > 1) return { status: 'AMBIGUOUS', binding: null };

    const fallback = matches.filter(b => b.meta_form_id === null);
    if (fallback.length === 1) return { status: 'MATCHED', binding: fallback[0] };
    return { status: 'AMBIGUOUS', binding: null };
  }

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
    const dedupKey = `${externalSource}:${String(externalLeadId)}`;
    if (this._queueDedupKeys.has(dedupKey)) {
      return { inserted: false, duplicate: true, event: null };
    }

    // Enforce bounded memory ceiling on Render Free Tier
    if (this._queueById.size >= this._maxQueueEntries) {
      const oldestKey = this._queueById.keys().next().value;
      if (oldestKey) {
        const oldest = this._queueById.get(oldestKey);
        this._queueById.delete(oldestKey);
        if (oldest) this._queueDedupKeys.delete(`${oldest.external_source}:${oldest.external_lead_id}`);
      }
    }

    const nowIso = new Date().toISOString();
    const event = {
      id: randomUUID(),
      organization_id: 1,
      binding_id: bindingId,
      project_id: projectId !== null && projectId !== undefined ? Number(projectId) : null,
      external_source: externalSource,
      external_lead_id: String(externalLeadId),
      meta_page_id: metaPageId ? String(metaPageId) : null,
      meta_ad_account_id: metaAdAccountId ? String(metaAdAccountId) : null,
      meta_form_id: metaFormId ? String(metaFormId) : null,
      meta_ad_id: metaAdId ? String(metaAdId) : null,
      meta_adset_id: metaAdsetId ? String(metaAdsetId) : null,
      meta_campaign_id: metaCampaignId ? String(metaCampaignId) : null,
      status,
      attempts: 0,
      max_attempts: Number(maxAttempts || 5),
      next_retry_at: nowIso,
      locked_by: null,
      locked_at: null,
      lease_expires_at: null,
      first_error_at: null,
      last_error_at: null,
      last_error_code: null,
      last_error_message: null,
      dlq_reason: null,
      quarantine_reason: quarantineReason,
      sanitized_payload: sanitizedPayload || {},
      processing_history: [{
        at: nowIso,
        event: status === 'QUARANTINED' ? 'ENQUEUED_QUARANTINED' : 'ENQUEUED',
        reason: quarantineReason || null,
      }],
      received_at: nowIso,
      completed_at: null,
      updated_at: nowIso,
    };

    this._queueDedupKeys.add(dedupKey);
    this._queueById.set(event.id, event);
    return { inserted: true, duplicate: false, event: { ...event } };
  }

  async claimNextJob({ workerId, leaseSeconds = 60 }) {
    const now = Date.now();
    const candidates = [...this._queueById.values()]
      .filter(q => (q.status === 'RECEIVED' || q.status === 'RETRY_PENDING') && Date.parse(q.next_retry_at) <= now)
      .sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));

    const job = candidates[0];
    if (!job) return null;

    const nowIso = new Date(now).toISOString();
    job.status = 'PROCESSING';
    job.attempts += 1;
    job.locked_by = String(workerId);
    job.locked_at = nowIso;
    job.lease_expires_at = new Date(now + leaseSeconds * 1000).toISOString();
    job.updated_at = nowIso;
    job.processing_history.push({ at: nowIso, event: 'CLAIMED', workerId: String(workerId), attempt: job.attempts });
    return { ...job };
  }

  async recoverStuckJobs() {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const recovered = [];
    for (const job of this._queueById.values()) {
      if (job.status === 'PROCESSING' && job.lease_expires_at && Date.parse(job.lease_expires_at) < now) {
        const exhausted = job.attempts >= job.max_attempts;
        job.status = exhausted ? 'DEAD_LETTER' : 'RETRY_PENDING';
        if (exhausted) job.dlq_reason = 'STALE_LEASE_MAX_ATTEMPTS';
        job.locked_by = null;
        job.locked_at = null;
        job.lease_expires_at = null;
        job.next_retry_at = nowIso;
        job.updated_at = nowIso;
        job.processing_history.push({ at: nowIso, event: 'STALE_LEASE_RECOVERED' });
        recovered.push({ id: job.id, status: job.status, attempts: job.attempts });
      }
    }
    return recovered;
  }

  async markCompleted(eventId, { workerId, expectedAttempt = null, metaCampaignId = null, metaAdsetId = null, metaAdId = null } = {}) {
    const job = this._queueById.get(eventId);
    if (!job || job.status !== 'PROCESSING' || job.locked_by !== String(workerId || 'worker')) return null;
    if (expectedAttempt !== null && job.attempts !== Number(expectedAttempt)) return null;

    const nowIso = new Date().toISOString();
    job.status = 'COMPLETED';
    if (metaCampaignId) job.meta_campaign_id = metaCampaignId;
    if (metaAdsetId) job.meta_adset_id = metaAdsetId;
    if (metaAdId) job.meta_ad_id = metaAdId;
    job.locked_by = null;
    job.locked_at = null;
    job.lease_expires_at = null;
    job.completed_at = nowIso;
    job.updated_at = nowIso;
    job.processing_history.push({ at: nowIso, event: 'COMPLETED', workerId: String(workerId || 'worker') });
    return { ...job };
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
    const job = this._queueById.get(eventId);
    if (!job || job.status !== 'PROCESSING' || job.locked_by !== String(workerId || 'worker')) return null;
    if (expectedAttempt !== null && job.attempts !== Number(expectedAttempt)) return null;

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const toDlq = !retryable || job.attempts >= job.max_attempts;
    job.status = toDlq ? 'DEAD_LETTER' : 'RETRY_PENDING';
    if (toDlq) job.dlq_reason = !retryable ? String(errorCode || 'ERROR') : 'MAX_ATTEMPTS_EXCEEDED';
    if (!job.first_error_at) job.first_error_at = nowIso;
    job.last_error_at = nowIso;
    job.last_error_code = String(errorCode || 'ERROR');
    job.last_error_message = scrubSecretsAndPii(errorMessage || errorCode || 'PROCESSING_ERROR', knownSecrets).slice(0, 500);
    job.next_retry_at = new Date(now + Number(backoffSeconds || 30) * 1000).toISOString();
    job.locked_by = null;
    job.locked_at = null;
    job.lease_expires_at = null;
    job.updated_at = nowIso;
    job.processing_history.push({
      at: nowIso,
      event: toDlq ? 'DEAD_LETTER' : 'RETRY_SCHEDULED',
      workerId: String(workerId || 'worker'),
      errorCode: job.last_error_code,
    });
    return { ...job };
  }

  async replayEvent(eventId, { actorId, bindingId = null, projectId = null }) {
    const job = this._queueById.get(eventId);
    if (!job || !['DEAD_LETTER', 'QUARANTINED'].includes(job.status)) return null;
    const nowIso = new Date().toISOString();
    job.status = 'RETRY_PENDING';
    if (bindingId) job.binding_id = bindingId;
    if (projectId !== null && projectId !== undefined) job.project_id = Number(projectId);
    job.attempts = 0;
    job.dlq_reason = null;
    job.quarantine_reason = null;
    job.next_retry_at = nowIso;
    job.locked_by = null;
    job.locked_at = null;
    job.lease_expires_at = null;
    job.updated_at = nowIso;
    job.processing_history.push({ at: nowIso, event: 'MANUAL_REPLAY', actorId: actorId ?? null });
    return { ...job };
  }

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
    const key = `${externalSource}:${String(externalLeadId)}`;
    if (this._touchpointsByKey.has(key)) return null;
    const nowIso = new Date().toISOString();
    const tp = Object.freeze({
      id: randomUUID(),
      project_id: Number(projectId),
      crm_lead_id: crmLeadId,
      contact_id: contactId,
      queue_event_id: queueEventId,
      external_source: externalSource,
      external_lead_id: String(externalLeadId),
      source_code: sourceCode,
      medium,
      meta_page_id: metaPageId,
      meta_ad_account_id: metaAdAccountId,
      campaign_id: campaignId,
      adset_id: adsetId,
      ad_id: adId,
      form_id: formId,
      leadgen_id: leadgenId,
      utm_source: utmSource,
      utm_medium: utmMedium,
      utm_campaign: utmCampaign,
      utm_content: utmContent,
      utm_term: utmTerm,
      is_first_touch: Boolean(isFirstTouch),
      masked_contact_preview: maskedContactPreview,
      external_created_at: externalCreatedAt,
      crm_received_at: nowIso,
      created_at: nowIso,
    });
    this._touchpointsByKey.set(key, tp);
    return tp;
  }

  async listQueue({ projectIds = null, statuses = null, limit = 50 } = {}) {
    let rows = [...this._queueById.values()];
    if (Array.isArray(projectIds)) {
      if (projectIds.length === 0) return [];
      const allowed = new Set(projectIds.map(Number));
      rows = rows.filter(r => r.project_id !== null && allowed.has(Number(r.project_id)));
    }
    if (Array.isArray(statuses) && statuses.length > 0) {
      const allowedSt = new Set(statuses);
      rows = rows.filter(r => allowedSt.has(r.status));
    }
    rows.sort((a, b) => Date.parse(b.received_at) - Date.parse(a.received_at));
    return rows.slice(0, Math.max(1, Math.min(200, Number(limit || 50)))).map(r => ({ ...r }));
  }

  async close() {
    // Ephemeral in-memory store: nothing to close
  }
}
