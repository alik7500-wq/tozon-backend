import express from 'express';
import helmet from 'helmet';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLeadAdsConfig } from './leadAds.config.js';
import { InMemoryLeadQueueRepository } from './inMemoryLeadQueue.repository.js';
import { LeadQueueRepository } from './leadQueue.repository.js';
import { MetaLeadWebhookService } from './leadWebhook.service.js';
import { LeadQueueWorkerService } from './leadQueueWorker.service.js';
import { MockMetaLeadAdsProvider } from './mockMetaLeadAds.provider.js';
import { LiveMetaLeadAdsProvider } from './liveMetaLeadAds.provider.js';
import { createLeadAdsRouter } from './leadAds.router.js';
import { createDryRunCrmIntakeAdapter } from './crmReuse.adapters.js';

const __filename = fileURLToPath(import.meta.url);

/**
 * Creates a memory-optimized (<100 MiB RSS) isolated Express application for the
 * Render Free Tier (512 MiB) Marketing Lead Ads Webhook Sandbox service (M04.2.1).
 *
 * - Defaults to lightweight zero-WASM InMemoryLeadQueueRepository (avoids PGlite ~350+ MiB WASM OOM).
 * - Preserves raw request bytes for HMAC-SHA256 verification before any JSON parser.
 * - Completely isolated from Production Supabase DB, Instagram Direct Webhook, and POPUTKI.ONLINE.
 * - Ephemeral storage ONLY (state resets on restart/spin-down; never claimed as persistent).
 */
export async function createLeadAdsWebhookSandboxApp({
  pgClient = null,
  config = null,
  provider = null,
  pilotBinding = null,
  logger = null,
} = {}) {
  const cfg = config || resolveLeadAdsConfig();
  const isEphemeralInMemory = !pgClient;
  const queueRepo = pgClient
    ? new LeadQueueRepository(pgClient)
    : new InMemoryLeadQueueRepository();

  if (pilotBinding?.metaPageId && pilotBinding?.projectId) {
    if (pgClient) {
      await pgClient.query(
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

  const workerService = new LeadQueueWorkerService({
    queueRepo,
    provider: activeProvider,
    config: cfg,
    workerId: 'sandbox-webhook-worker',
    crmIntakeAdapter: createDryRunCrmIntakeAdapter(),
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());

  // Health check (never exposes secrets or tokens)
  app.get('/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'tozon-marketing-webhook-sandbox',
      provider: activeProvider.getProviderId(),
      isMock: activeProvider.isMock(),
      webhookEnabled: cfg.webhookEnabled,
      workerEnabled: cfg.workerEnabled,
      apiVersion: cfg.apiVersion,
      dbMode: isEphemeralInMemory ? 'EPHEMERAL_IN_MEMORY_SANDBOX' : 'ISOLATED_POSTGRES_SANDBOX',
      ephemeralStorage: isEphemeralInMemory,
    });
  });

  // Mount isolated Meta Lead Ads Webhook BEFORE any global JSON parser so raw bytes stay intact
  app.use('/api/marketing', createLeadAdsRouter({
    webhookService,
    workerService,
    queueRepo,
    maxBodyBytes: cfg.maxBodyBytes,
    logger: logger || undefined,
  }));

  return { app, db: pgClient || queueRepo, queueRepo, webhookService, workerService, provider: activeProvider };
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

  createLeadAdsWebhookSandboxApp({ pilotBinding }).then(({ app }) => {
    app.listen(port, host, () => {
      const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
      console.log(`[tozon-marketing-webhook-sandbox] listening on http://${host}:${port} (ephemeral in-memory sandbox, RSS=${rssMb} MiB)`);
    });
  }).catch((err) => {
    console.error('[tozon-marketing-webhook-sandbox] failed to start:', err.message);
    process.exit(1);
  });
}
