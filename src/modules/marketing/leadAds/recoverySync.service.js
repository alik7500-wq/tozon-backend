import { MarketingApiError } from '../errors/marketingErrors.js';
import { assertLiveLeadAdsAllowed, resolveLeadAdsConfig } from './leadAds.config.js';

/**
 * Manual / On-Demand Recovery Sync Service (M04.2A §10).
 * - Fetches missed leads from Meta Instant Forms with cursor pagination & request bounds.
 * - Maintains per-(projectId, formId) checkpoint and in-flight lock preventing parallel runs.
 * - Enqueues every lead through LeadQueueRepository (reusing DB-level technical deduplication).
 * - NEVER runs on an automatic cron schedule; requires explicit invocation.
 * - Does NOT assume 90 days is guaranteed by Meta; respects configurable windowDays.
 */
export class LeadRecoverySyncService {
  constructor({ queueRepo, provider, config = null } = {}) {
    if (!queueRepo) throw new Error('LeadRecoverySyncService requires queueRepo');
    if (!provider) throw new Error('LeadRecoverySyncService requires provider');
    this._repo = queueRepo;
    this._provider = provider;
    this._config = config || resolveLeadAdsConfig();
    this._checkpoints = new Map(); // key: `${projectId}:${formId}` -> ISO timestamp
    this._inFlightKeys = new Set();
  }

  getCheckpoint(projectId, formId) {
    return this._checkpoints.get(`${projectId}:${formId}`) || null;
  }

  async syncForm({
    metaPageId,
    formId,
    windowDays = 7,
    maxPages = 5,
    pageSize = 50,
  }) {
    if (!this._config.recoveryEnabled) {
      throw new MarketingApiError('Recovery Sync отключён feature flag (MARKETING_LEAD_ADS_RECOVERY_ENABLED=false)', {
        code: 'MARKETING_LEAD_ADS_RECOVERY_DISABLED',
        statusCode: 503,
        retryable: false,
      });
    }
    if (!this._provider.isMock()) {
      assertLiveLeadAdsAllowed(this._config);
    }

    // Strict routing via mkt_lead_channel_bindings (never trust campaign name!)
    const bindingRes = await this._repo.resolveActiveBinding({
      channelType: 'META_LEAD_ADS',
      metaPageId,
      metaFormId: formId,
    });
    if (bindingRes.status !== 'MATCHED') {
      throw new MarketingApiError(
        `Recovery Sync заблокирован: для страницы ${metaPageId} и формы ${formId} отсутствует однозначная активная привязка (${bindingRes.status})`,
        { code: 'RECOVERY_BINDING_NOT_FOUND', statusCode: 422, retryable: false },
      );
    }

    const projectId = Number(bindingRes.binding.project_id);
    const lockKey = `${projectId}:${formId}`;
    const hasPersistentCheckpoints = typeof this._repo.acquireRecoveryLock === 'function'
      && typeof this._repo.releaseRecoveryLock === 'function';
    const workerId = `recovery-sync-${process.pid}`;

    if (this._inFlightKeys.has(lockKey)) {
      throw new MarketingApiError(`Recovery Sync для формы ${formId} (projectId=${projectId}) уже выполняется`, {
        code: 'RECOVERY_SYNC_IN_FLIGHT',
        statusCode: 409,
        retryable: false,
      });
    }

    let persistentLock = null;
    if (hasPersistentCheckpoints) {
      persistentLock = await this._repo.acquireRecoveryLock({
        projectId,
        metaPageId,
        metaFormId: formId,
        workerId,
        leaseSeconds: this._config.leaseSeconds || 120,
      });
      if (!persistentLock.acquired) {
        throw new MarketingApiError(`Recovery Sync для формы ${formId} (projectId=${projectId}) уже выполняется другим процессом`, {
          code: 'RECOVERY_SYNC_IN_FLIGHT',
          statusCode: 409,
          retryable: false,
        });
      }
    }

    this._inFlightKeys.add(lockKey);
    let newestCreatedIso = null;
    let syncFailedError = null;
    try {
      const existingCheckpoint = persistentLock?.checkpointIso || this.getCheckpoint(projectId, formId);
      const boundedWindowDays = Math.max(1, Math.min(90, Number(windowDays || 7)));
      const sinceIso = existingCheckpoint || new Date(Date.now() - boundedWindowDays * 86400 * 1000).toISOString();

      let cursor = null;
      let pagesFetched = 0;
      newestCreatedIso = existingCheckpoint;
      const report = {
        projectId,
        metaPageId: String(metaPageId),
        formId: String(formId),
        sinceIso,
        pagesFetched: 0,
        fetchedTotal: 0,
        newEnqueued: 0,
        duplicates: 0,
        rejected: 0,
        truncatedByPageLimit: false,
        checkpointIso: existingCheckpoint,
      };

      const maxPagesSafe = Math.max(1, Math.min(20, Number(maxPages || 5)));

      while (pagesFetched < maxPagesSafe) {
        const page = await this._provider.getFormLeads({
          formId,
          sinceIso,
          cursor,
          limit: pageSize,
        });
        pagesFetched += 1;
        report.pagesFetched = pagesFetched;

        const leads = Array.isArray(page?.data) ? page.data : [];
        report.fetchedTotal += leads.length;

        for (const lead of leads) {
          if (!lead?.externalLeadId) {
            report.rejected += 1;
            continue;
          }

          if (lead.createdTime && (!newestCreatedIso || Date.parse(lead.createdTime) > Date.parse(newestCreatedIso))) {
            newestCreatedIso = lead.createdTime;
          }

          const enq = await this._repo.enqueueEvent({
            bindingId: bindingRes.binding.id,
            projectId,
            externalSource: 'META_LEAD_ADS',
            externalLeadId: lead.externalLeadId,
            metaPageId: String(metaPageId),
            metaAdAccountId: bindingRes.binding.meta_ad_account_id || null,
            metaFormId: String(formId),
            metaAdId: lead.adId || null,
            metaAdsetId: lead.adsetId || null,
            metaCampaignId: lead.campaignId || null,
            status: 'RECEIVED',
            maxAttempts: this._config.maxAttempts,
            sanitizedPayload: {
              source: 'RECOVERY_SYNC',
              leadgen_id: lead.externalLeadId,
              form_id: String(formId),
              created_time: lead.createdTime || null,
            },
          });

          if (enq.duplicate) report.duplicates += 1;
          else report.newEnqueued += 1;
        }

        if (!page?.hasMore || !page?.nextCursor) {
          break;
        }
        cursor = page.nextCursor;
        if (pagesFetched >= maxPagesSafe) {
          report.truncatedByPageLimit = true;
        }
      }

      if (newestCreatedIso) {
        this._checkpoints.set(lockKey, newestCreatedIso);
        report.checkpointIso = newestCreatedIso;
      }

      return report;
    } catch (err) {
      syncFailedError = err;
      throw err;
    } finally {
      this._inFlightKeys.delete(lockKey);
      if (hasPersistentCheckpoints && persistentLock && !persistentLock.fallbackInMemory) {
        await this._repo.releaseRecoveryLock({
          projectId,
          metaPageId,
          metaFormId: formId,
          workerId,
          checkpointIso: newestCreatedIso,
          status: syncFailedError ? 'FAILED' : 'SUCCEEDED',
          errorCode: syncFailedError?.code || null,
          errorMessage: syncFailedError?.message || null,
          knownSecrets: [this._config.appSecret, this._config.verifyToken, this._config.sandboxDatabaseUrl],
        });
      }
    }
  }
}
