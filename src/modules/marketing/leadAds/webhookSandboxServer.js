import express from 'express';
import helmet from 'helmet';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { resolveLeadAdsConfig } from './leadAds.config.js';
import { LeadQueueRepository } from './leadQueue.repository.js';
import { MetaLeadWebhookService } from './leadWebhook.service.js';
import { LeadQueueWorkerService } from './leadQueueWorker.service.js';
import { MockMetaLeadAdsProvider } from './mockMetaLeadAds.provider.js';
import { LiveMetaLeadAdsProvider } from './liveMetaLeadAds.provider.js';
import { createLeadAdsRouter } from './leadAds.router.js';
import { createDryRunCrmIntakeAdapter } from './crmReuse.adapters.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const MIGRATIONS_DIR = resolve(__dirname, '../../../db/migrations');

/**
 * Creates an isolated Express application for the Marketing Lead Ads Webhook Sandbox service.
 * - Uses isolated PGlite (NEVER connects to Production Supabase DB).
 * - Preserves raw request bytes for HMAC-SHA256 verification before any JSON parser.
 * - Completely isolated from Production Instagram Direct Webhook and POPUTKI.ONLINE.
 */
export async function createLeadAdsWebhookSandboxApp({
  pgClient = null,
  config = null,
  provider = null,
  pilotBinding = null,
} = {}) {
  const cfg = config || resolveLeadAdsConfig();
  let db = pgClient;
  if (!db) {
    db = new PGlite();
    const readSql = (f) => readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8');
    await db.exec(readSql('085_mkt_lead_channel_bindings.sql'));
    await db.exec(readSql('086_mkt_lead_ingest_queue.sql'));
    await db.exec(readSql('087_mkt_lead_touchpoints.sql'));
    await db.exec(readSql('088_mkt_deal_attributions.sql'));
  }

  if (pilotBinding?.metaPageId && pilotBinding?.projectId) {
    await db.query(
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
  }

  const queueRepo = new LeadQueueRepository(db);
  const webhookService = new MetaLeadWebhookService({ queueRepo, config: cfg });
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
      dbMode: 'ISOLATED_PGLITE_SANDBOX',
    });
  });

  // Mount isolated Meta Lead Ads Webhook BEFORE any global JSON parser so raw bytes stay intact
  app.use('/api/marketing', createLeadAdsRouter({
    webhookService,
    workerService,
    queueRepo,
    maxBodyBytes: cfg.maxBodyBytes,
  }));

  return { app, db, queueRepo, webhookService, workerService, provider: activeProvider };
}

// Standalone entrypoint when invoked directly (e.g., on isolated Render test service)
if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT || 4090);
  const pilotBinding = process.env.META_LEAD_ADS_PAGE_ID
    ? {
      projectId: Number(process.env.META_LEAD_ADS_PILOT_PROJECT_ID || 3),
      metaPageId: process.env.META_LEAD_ADS_PAGE_ID,
      metaAdAccountId: process.env.META_AD_ACCOUNT_ID || 'act_1487124836940471',
      metaFormId: process.env.META_LEAD_ADS_FORM_ID || null,
    }
    : null;

  createLeadAdsWebhookSandboxApp({ pilotBinding }).then(({ app }) => {
    app.listen(port, () => {
      console.log(`[tozon-marketing-webhook-sandbox] listening on port ${port} (isolated PGlite, no Production DB)`);
    });
  }).catch((err) => {
    console.error('[tozon-marketing-webhook-sandbox] failed to start:', err.message);
    process.exit(1);
  });
}
