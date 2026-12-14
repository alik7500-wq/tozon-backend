import { MarketingApiError } from '../errors/marketingErrors.js';
import {
  assertLiveLeadAdsAllowed,
  resolveLeadAdsConfig,
} from './leadAds.config.js';
import { normalizeMetaLead } from './leadNormalizer.service.js';
import { FormMappingRegistry } from './formMapping.service.js';

/**
 * Asynchronous Lead Ingest Queue Worker (M04.1 §6–§7).
 * - Atomically claims jobs via FOR UPDATE SKIP LOCKED (safe for parallel workers).
 * - Recovers stuck PROCESSING leases.
 * - Enriches missing ad/campaign metadata via provider.getAdMetadata().
 * - Records append-only mkt_lead_touchpoints with masked contact preview (NO real CRM leads in M04.1).
 * - Routes exhausted/non-retryable errors to DEAD_LETTER with safe manual replay.
 * - NEVER sends lead PII to OpenAI.
 */
export class LeadQueueWorkerService {
  constructor({
    queueRepo,
    provider,
    config = null,
    workerId = 'lead-worker-1',
    crmIntakeAdapter = null,
    formMappingRegistry = null,
    liveWindowExpiresAtMs = null,
  } = {}) {
    if (!queueRepo) throw new Error('LeadQueueWorkerService requires queueRepo');
    if (!provider) throw new Error('LeadQueueWorkerService requires provider');
    this._repo = queueRepo;
    this._provider = provider;
    this._config = config || resolveLeadAdsConfig();
    this._workerId = workerId;
    this._crmIntakeAdapter = crmIntakeAdapter;
    this._formMappingRegistry = formMappingRegistry || new FormMappingRegistry();
    this._liveWindowExpiresAtMs = typeof liveWindowExpiresAtMs === 'number' ? liveWindowExpiresAtMs : null;
  }

  _assertExecutionAllowed() {
    if (!this._config.workerEnabled) {
      throw new MarketingApiError('Обработчик очереди рекламных лидов отключён (MARKETING_LEAD_ADS_WORKER_ENABLED=false)', {
        code: 'MARKETING_LEAD_ADS_WORKER_DISABLED',
        statusCode: 503,
        retryable: false,
      });
    }
    if (this._liveWindowExpiresAtMs !== null && Date.now() >= this._liveWindowExpiresAtMs) {
      throw new MarketingApiError('Окно контролируемого Live-тестирования истекло (серверная автоостановка Live Worker)', {
        code: 'MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED',
        statusCode: 503,
        retryable: false,
      });
    }
    if (!this._provider.isMock()) {
      assertLiveLeadAdsAllowed(this._config);
    }
  }

  async recoverStuckJobs() {
    this._assertExecutionAllowed();
    return this._repo.recoverStuckJobs();
  }

  /**
   * Claims and processes a single job atomically. Returns null if queue is empty.
   */
  async processNextJob() {
    this._assertExecutionAllowed();
    const job = await this._repo.claimNextJob({
      workerId: this._workerId,
      leaseSeconds: this._config.leaseSeconds,
    });
    if (!job) return null;

    const startedAt = Date.now();
    try {
      const lead = await this._provider.getLeadById({
        leadgenId: job.external_lead_id,
        pageId: job.meta_page_id,
      });

      let campaignId = lead.campaignId || job.meta_campaign_id || null;
      let adsetId = lead.adsetId || job.meta_adset_id || null;
      const adId = lead.adId || job.meta_ad_id || null;

      if ((!campaignId || !adsetId) && adId) {
        const meta = await this._provider.getAdMetadata({ adId });
        if (meta) {
          campaignId = campaignId || meta.campaignId || null;
          adsetId = adsetId || meta.adsetId || null;
        }
      }

      const normalizedLead = normalizeMetaLead(
        {
          ...lead,
          formId: job.meta_form_id || lead.formId || null,
        },
        { formMappingRegistry: this._formMappingRegistry },
      );
      const maskedPreview = normalizedLead.maskedPreview;
      const sourceCode = lead.platform === 'ig' ? 'INSTAGRAM_LEAD_ADS' : 'FACEBOOK_LEAD_ADS';

      let slaFirstContactMinutes = 15;
      if (job.binding_id && typeof this._repo.getBindingById === 'function') {
        const binding = await this._repo.getBindingById(job.binding_id);
        if (binding?.sla_first_contact_minutes) {
          slaFirstContactMinutes = Number(binding.sla_first_contact_minutes);
        }
      }

      let crmLeadId = null;
      let contactId = null;
      let intakeResult = null;
      if (this._crmIntakeAdapter && typeof this._crmIntakeAdapter.dryRunOrIntake === 'function') {
        intakeResult = await this._crmIntakeAdapter.dryRunOrIntake({
          projectId: Number(job.project_id),
          externalLeadId: job.external_lead_id,
          sourceCode,
          maskedPreview,
          normalizedLead,
          attribution: {
            pageId: job.meta_page_id || lead.pageId || null,
            formId: job.meta_form_id || lead.formId || null,
            campaignId,
            adsetId,
            adId,
          },
          slaFirstContactMinutes,
          receivedAt: lead.createdTime || job.received_at || new Date().toISOString(),
        });
        crmLeadId = intakeResult?.crmLeadId ?? null;
        contactId = intakeResult?.contactId ?? null;
      }

      const isFirstTouch = intakeResult?.action !== 'APPEND_REPEAT_TOUCHPOINT';
      const touchpoint = await this._repo.recordTouchpoint({
        projectId: Number(job.project_id),
        crmLeadId,
        contactId,
        queueEventId: job.id,
        externalSource: job.external_source,
        externalLeadId: job.external_lead_id,
        sourceCode,
        medium: 'paid_social',
        metaPageId: job.meta_page_id || lead.pageId || null,
        metaAdAccountId: job.meta_ad_account_id || null,
        campaignId,
        adsetId,
        adId,
        formId: job.meta_form_id || lead.formId || null,
        leadgenId: job.external_lead_id,
        isFirstTouch,
        maskedContactPreview: maskedPreview,
        externalCreatedAt: lead.createdTime || null,
      });

      const completed = await this._repo.markCompleted(job.id, {
        workerId: this._workerId,
        expectedAttempt: Number(job.attempts),
        metaCampaignId: campaignId,
        metaAdsetId: adsetId,
        metaAdId: adId,
      });

      if (!completed) {
        return { outcome: 'STALE_WORKER_FENCED', job: null, touchpoint };
      }

      if (typeof this._repo.recordProcessingAttempt === 'function') {
        await this._repo.recordProcessingAttempt({
          queueEventId: job.id,
          projectId: job.project_id,
          attemptNumber: Number(job.attempts),
          workerId: this._workerId,
          outcome: 'COMPLETED',
          durationMs: Date.now() - startedAt,
        });
      }

      return { outcome: 'COMPLETED', job: completed, touchpoint, normalizedLead, intakeResult };
    } catch (err) {
      const retryable = err instanceof MarketingApiError ? Boolean(err.retryable) : true;
      const errorCode = err?.code || 'LEAD_WORKER_ERROR';
      const baseBackoff = 30 * (2 ** Math.max(0, Number(job.attempts || 1) - 1));
      const backoffSeconds = err?.retryAfterSeconds
        ? Math.max(Number(err.retryAfterSeconds), baseBackoff)
        : Math.min(7200, baseBackoff);

      const updated = await this._repo.markRetryOrDeadLetter(job.id, {
        workerId: this._workerId,
        expectedAttempt: Number(job.attempts),
        errorCode,
        errorMessage: err?.message || errorCode,
        retryable,
        backoffSeconds,
        knownSecrets: [this._config.appSecret, this._config.verifyToken, this._config.sandboxDatabaseUrl],
      });

      if (updated && typeof this._repo.recordProcessingAttempt === 'function') {
        await this._repo.recordProcessingAttempt({
          queueEventId: job.id,
          projectId: job.project_id,
          attemptNumber: Number(job.attempts),
          workerId: this._workerId,
          outcome: updated.status === 'DEAD_LETTER' ? 'DEAD_LETTER' : 'RETRY_SCHEDULED',
          errorCode,
          errorMessage: err?.message || errorCode,
          durationMs: Date.now() - startedAt,
          knownSecrets: [this._config.appSecret, this._config.verifyToken, this._config.sandboxDatabaseUrl],
        });
      }

      return {
        outcome: updated?.status || 'STALE_WORKER_FENCED',
        job: updated,
        errorCode,
      };
    }
  }

  /**
   * Safe manual replay of a DEAD_LETTER or QUARANTINED job after issue resolution.
   */
  async replayDeadLetter(eventId, { actorId, allowedProjectIds = null }) {
    const list = await this._repo.listQueue({ statuses: ['DEAD_LETTER', 'QUARANTINED'], limit: 200 });
    const target = list.find(e => e.id === eventId);
    if (!target) {
      throw new MarketingApiError('Событие не найдено в DLQ / Карантине или уже завершено', {
        code: 'MARKETING_DLQ_EVENT_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (Array.isArray(allowedProjectIds)) {
      if (target.project_id === null || target.project_id === undefined || !allowedProjectIds.includes(Number(target.project_id))) {
        throw new MarketingApiError('Доступ к повторной обработке события другого проекта запрещён', {
          code: 'MARKETING_LEADS_PROJECT_FORBIDDEN',
          statusCode: 403,
        });
      }
    }

    let bindingId = target.binding_id;
    let projectId = target.project_id;
    if (target.status === 'QUARANTINED' && target.meta_page_id) {
      const resolved = await this._repo.resolveActiveBinding({
        channelType: 'META_LEAD_ADS',
        metaPageId: target.meta_page_id,
        metaFormId: target.meta_form_id,
      });
      if (resolved.status !== 'MATCHED') {
        throw new MarketingApiError('Невозможно повторить событие из карантина: активная однозначная привязка страницы к ЖК всё ещё отсутствует', {
          code: 'MARKETING_BINDING_STILL_MISSING',
          statusCode: 422,
        });
      }
      bindingId = resolved.binding.id;
      projectId = Number(resolved.binding.project_id);
    }

    return this._repo.replayEvent(eventId, { actorId, bindingId, projectId });
  }
}
