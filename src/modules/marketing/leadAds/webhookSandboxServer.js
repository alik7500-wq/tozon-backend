import express from 'express';
import helmet from 'helmet';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateLiveWindow, resolveLeadAdsConfig } from './leadAds.config.js';
import { InMemoryLeadQueueRepository } from './inMemoryLeadQueue.repository.js';
import { LeadQueueRepository } from './leadQueue.repository.js';
import { createPostgresSandboxClient, classifySandboxDbError, verifyMigration091ServerAccess } from './postgresSandboxClient.js';
import { MetaLeadWebhookService } from './leadWebhook.service.js';
import { LeadQueueWorkerService } from './leadQueueWorker.service.js';
import { LeadRecoverySyncService } from './recoverySync.service.js';
import { SandboxCrmIntakeService } from './sandboxCrmIntake.service.js';
import { MockMetaLeadAdsProvider } from './mockMetaLeadAds.provider.js';
import { LiveMetaLeadAdsProvider } from './liveMetaLeadAds.provider.js';
import { createLeadAdsRouter } from './leadAds.router.js';
import { createDryRunCrmIntakeAdapter } from './crmReuse.adapters.js';

const __filename = fileURLToPath(import.meta.url);

/**
 * Creates a memory-optimized (<100 MiB RSS) isolated Express application for the
 * Render Free Tier (512 MiB) Marketing Lead Ads Webhook Sandbox service (M04.2.1 + M04.3).
 *
 * - Supports persistent Supabase PostgreSQL Sandbox via MARKETING_LEAD_ADS_STORAGE_MODE=postgres
 *   + MARKETING_SANDBOX_DATABASE_URL (fail-closed Production DB guard).
 * - Falls back to lightweight zero-WASM InMemoryLeadQueueRepository ONLY when storageMode=memory.
 * - Preserves raw request bytes for HMAC-SHA256 verification before any JSON parser.
 * - Completely isolated from Production Supabase DB, Instagram Direct Webhook, and POPUTKI.ONLINE.
 */
export async function createLeadAdsWebhookSandboxApp({
  pgClient = null,
  config = null,
  provider = null,
  pilotBinding = null,
  enableSandboxCrmIntake = false,
  triggerMinIntervalMs = 500,
  logger = null,
} = {}) {
  const cfg = config || resolveLeadAdsConfig();
  let activePgClient = pgClient;
  let ownsPgClient = false;

  if (!activePgClient && cfg.storageMode === 'postgres') {
    // Fail-closed: validates URI against Production DB guard before opening any connection
    activePgClient = createPostgresSandboxClient(cfg.sandboxDatabaseUrl, {
      passwordOverride: process.env.MARKETING_SANDBOX_DB_PASSWORD || '',
    });
    ownsPgClient = true;
  }

  const isEphemeralInMemory = !activePgClient;
  const queueRepo = activePgClient
    ? new LeadQueueRepository(activePgClient)
    : new InMemoryLeadQueueRepository();

  if (pilotBinding?.metaPageId && pilotBinding?.projectId) {
    if (activePgClient) {
      await activePgClient.query(
        `INSERT INTO public.mkt_lead_channel_bindings
           (project_id, channel_type, meta_page_id, meta_ad_account_id, meta_form_id, is_active)
         VALUES ($1, 'META_LEAD_ADS', $2, $3, $4, TRUE)
         ON CONFLICT DO NOTHING`,
        [
          Number(pilotBinding.projectId),
          String(pilotBinding.metaPageId),
          pilotBinding.metaAdAccountId ? String(pilotBinding.metaAdAccountId) : null,
          pilotBinding.metaFormId ? String(pilotBinding.metaFormId) : null,
        ],
      );
    } else {
      await queueRepo.addBinding({
        projectId: Number(pilotBinding.projectId),
        channelType: 'META_LEAD_ADS',
        metaPageId: String(pilotBinding.metaPageId),
        metaAdAccountId: pilotBinding.metaAdAccountId ? String(pilotBinding.metaAdAccountId) : null,
        metaFormId: pilotBinding.metaFormId ? String(pilotBinding.metaFormId) : null,
        isActive: true,
      });
    }
  }

  const webhookService = new MetaLeadWebhookService({ queueRepo, config: cfg, logger: logger || undefined });
  const activeProvider = provider || (
    cfg.provider === 'live' && cfg.enabled
      ? new LiveMetaLeadAdsProvider({
        config: cfg,
        pageAccessToken: process.env.META_LEAD_ADS_PAGE_TOKEN || '',
        adsReadToken: process.env.META_ACCESS_TOKEN || '',
      })
      : new MockMetaLeadAdsProvider()
  );

  const sandboxIntakeService = activePgClient && enableSandboxCrmIntake
    ? new SandboxCrmIntakeService({ pgClient: activePgClient })
    : null;

  const bootLiveWindow = evaluateLiveWindow(cfg);
  const isLiveWorkerArmed = Boolean(
    cfg.workerEnabled && cfg.provider === 'live' && cfg.enabled && bootLiveWindow.allowed,
  );

  const workerService = new LeadQueueWorkerService({
    queueRepo,
    provider: activeProvider,
    config: cfg,
    workerId: 'sandbox-webhook-worker',
    crmIntakeAdapter: sandboxIntakeService || createDryRunCrmIntakeAdapter(),
  });

  const recoveryService = new LeadRecoverySyncService({
    queueRepo,
    provider: activeProvider,
    config: cfg,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());

  // Health check (never exposes secrets, passwords, usernames, or connection URIs)
  const logFn = typeof logger === 'function' ? logger : (entry) => console.log(JSON.stringify(entry));
  app.get('/health', async (_req, res) => {
    let dbReachable = true;
    let dbErrorCode = null;
    let dbDiagnosticCode = null;
    if (activePgClient) {
      if (typeof activePgClient.healthCheckDetails === 'function') {
        const details = await activePgClient.healthCheckDetails();
        dbReachable = details.ok;
        dbErrorCode = details.errorCode;
        dbDiagnosticCode = details.diagnosticCode;
      } else {
        try {
          if (typeof activePgClient.healthCheck === 'function') {
            dbReachable = await activePgClient.healthCheck();
          } else {
            await activePgClient.query('SELECT 1');
            dbReachable = true;
          }
        } catch (err) {
          dbReachable = false;
          const classified = classifySandboxDbError(err, activePgClient.meta || null);
          dbErrorCode = classified.errorCode;
          dbDiagnosticCode = classified.diagnosticCode;
        }
      }
      if (!dbReachable) {
        logFn({
          ts: new Date().toISOString(),
          event: 'SANDBOX_DB_HEALTH_FAILED',
          db_host: activePgClient.meta?.host || null,
          db_port: activePgClient.meta?.port || null,
          error_code: dbErrorCode,
          diagnostic_code: dbDiagnosticCode,
        });
      }
    }
    const currentLiveWindow = evaluateLiveWindow(cfg);
    const workerActive = Boolean(
      cfg.workerEnabled && (!currentLiveWindow.applicable || currentLiveWindow.allowed),
    );
    const statusCode = dbReachable ? 200 : 503;
    res.status(statusCode).json({
      ok: dbReachable,
      service: 'tozon-marketing-webhook-sandbox',
      provider: activeProvider.getProviderId(),
      isMock: activeProvider.isMock(),
      webhookEnabled: cfg.webhookEnabled,
      workerEnabled: cfg.workerEnabled,
      workerActive,
      liveWindowStatus: currentLiveWindow.status,
      liveWindowExpiresAt: currentLiveWindow.expiresAtIso,
      liveWindowExpired: currentLiveWindow.expired,
      sandboxCrmIntakeEnabled: Boolean(sandboxIntakeService),
      hasPageToken: Boolean(process.env.META_LEAD_ADS_PAGE_TOKEN),
      allowedPageIds: cfg.allowedPageIds,
      allowedFormIds: cfg.allowedFormIds,
      apiVersion: cfg.apiVersion,
      dbMode: isEphemeralInMemory ? 'EPHEMERAL_IN_MEMORY_SANDBOX' : 'PERSISTENT_POSTGRES_SANDBOX',
      ephemeralStorage: isEphemeralInMemory,
      dbReachable,
      ...(activePgClient?.meta ? { dbHost: activePgClient.meta.host, dbPort: activePgClient.meta.port } : {}),
      ...(!dbReachable && dbErrorCode ? { dbErrorCode, dbDiagnosticCode } : {}),
    });
  });

  // Mount isolated Meta Lead Ads Webhook BEFORE any global JSON parser so raw bytes stay intact
  app.use('/api/marketing', createLeadAdsRouter({
    webhookService,
    workerService,
    queueRepo,
    recoveryService,
    sandboxIntakeService,
    maxBodyBytes: cfg.maxBodyBytes,
    triggerMinIntervalMs,
    logger: logger || undefined,
  }));

  // Guaranteed server-side background worker loop bound strictly to absolute UTC MARKETING_LEAD_ADS_LIVE_EXPIRES_AT
  // NEVER extends deadline on restart, cold start, or /health requests.
  let workerPollTimer = null;
  let workerLoopInFlight = false;
  if (cfg.workerEnabled && cfg.provider === 'live' && cfg.enabled && !bootLiveWindow.allowed) {
    logFn({
      ts: new Date().toISOString(),
      event: 'LIVE_WORKER_BLOCKED_ON_BOOT',
      live_window_status: bootLiveWindow.status,
      live_window_expires_at: bootLiveWindow.expiresAtIso,
    });
  } else if (isLiveWorkerArmed && activePgClient) {
    logFn({
      ts: new Date().toISOString(),
      event: 'LIVE_WORKER_ARMED',
      live_window_status: bootLiveWindow.status,
      live_window_expires_at: bootLiveWindow.expiresAtIso,
      allowed_page_ids: cfg.allowedPageIds,
      allowed_form_ids: cfg.allowedFormIds,
    });
    workerPollTimer = setInterval(async () => {
      const win = evaluateLiveWindow(cfg);
      if (!win.allowed) {
        clearInterval(workerPollTimer);
        workerPollTimer = null;
        logFn({
          ts: new Date().toISOString(),
          event: 'LIVE_WORKER_AUTO_STOPPED_WINDOW_EXPIRED',
          live_window_status: win.status,
          live_window_expires_at: win.expiresAtIso,
        });
        return;
      }
      if (workerLoopInFlight) return;
      workerLoopInFlight = true;
      try {
        const res = await workerService.processNextJob();
        if (res) {
          logFn({
            ts: new Date().toISOString(),
            event: 'WORKER_JOB_PROCESSED',
            queue_id: res.jobId || null,
            leadgen_id: res.externalLeadId || null,
            outcome: res.outcome || null,
            project_id: res.projectId || null,
            intake_action: res.intakeResult?.action || null,
            intake_status: res.intakeResult?.intakeStatus || null,
            lead_id: res.intakeResult?.leadId || null,
            contact_id: res.intakeResult?.contactId || null,
            error_code: res.errorCode || null,
          });
        }
      } catch (err) {
        logFn({
          ts: new Date().toISOString(),
          event: 'WORKER_LOOP_ERROR',
          error_code: err?.code || 'WORKER_ERROR',
        });
      } finally {
        workerLoopInFlight = false;
      }
    }, 3000);
    if (typeof workerPollTimer.unref === 'function') workerPollTimer.unref();
  }

  const close = async () => {
    if (workerPollTimer) {
      clearInterval(workerPollTimer);
      workerPollTimer = null;
    }
    if (ownsPgClient && activePgClient && typeof activePgClient.close === 'function') {
      await activePgClient.close();
    }
  };

  return {
    app,
    db: activePgClient || queueRepo,
    queueRepo,
    webhookService,
    workerService,
    recoveryService,
    sandboxIntakeService,
    provider: activeProvider,
    close,
  };
}

// Standalone entrypoint when invoked directly on Render Free Tier (binds 0.0.0.0:$PORT)
if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT || 4090);
  const host = '0.0.0.0';
  const pilotBinding = process.env.META_LEAD_ADS_PAGE_ID
    ? {
      projectId: Number(process.env.META_LEAD_ADS_PILOT_PROJECT_ID || 3),
      metaPageId: process.env.META_LEAD_ADS_PAGE_ID,
      metaAdAccountId: process.env.META_AD_ACCOUNT_ID || 'act_1487124836940471',
      metaFormId: process.env.META_LEAD_ADS_FORM_ID || null,
    }
    : null;

  const enableSandboxCrm = String(process.env.MARKETING_SANDBOX_CRM_INTAKE_ENABLED || 'false').trim().toLowerCase() === 'true';
  createLeadAdsWebhookSandboxApp({ pilotBinding, enableSandboxCrmIntake: enableSandboxCrm }).then(async ({ app, db, close }) => {
    const modeLabel = db && typeof db.query === 'function' ? 'persistent postgres sandbox' : 'ephemeral in-memory sandbox';
    if (db && typeof db.healthCheckDetails === 'function') {
      const bootCheck = await db.healthCheckDetails();
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        event: bootCheck.ok ? 'SANDBOX_DB_CONNECTED' : 'SANDBOX_DB_CONNECT_FAILED',
        db_host: db.meta?.host || null,
        db_port: db.meta?.port || null,
        error_code: bootCheck.errorCode,
        diagnostic_code: bootCheck.diagnosticCode,
      }));
      if (bootCheck.ok) {
        const m053Access = await verifyMigration091ServerAccess(db);
        console.log(JSON.stringify({
          ts: new Date().toISOString(),
          ...m053Access,
        }));
      }
    }
    const server = app.listen(port, host, () => {
      const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
      console.log(`[tozon-marketing-webhook-sandbox] listening on http://${host}:${port} (${modeLabel}, RSS=${rssMb} MiB)`);
    });
    const shutdown = () => {
      server.close(() => {
        close().finally(() => process.exit(0));
      });
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }).catch((err) => {
    console.error('[tozon-marketing-webhook-sandbox] failed to start:', err.message);
    process.exit(1);
  });
}
