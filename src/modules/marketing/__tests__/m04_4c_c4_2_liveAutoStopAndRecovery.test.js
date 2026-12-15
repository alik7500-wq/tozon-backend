import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import {
  resolveLeadAdsConfig,
  evaluateLiveWindow,
  assertLiveWindowActive,
} from '../leadAds/leadAds.config.js';
import { createLeadAdsWebhookSandboxApp } from '../leadAds/webhookSandboxServer.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { SandboxCrmIntakeService } from '../leadAds/sandboxCrmIntake.service.js';
import { MetaLeadWebhookService, computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';
import { LiveMetaLeadAdsProvider } from '../leadAds/liveMetaLeadAds.provider.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const ALL_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
  '090_mkt_sandbox_crm_intake.sql',
];

async function createIsolatedPg() {
  const pg = new PGlite();
  for (const f of ALL_MIGRATIONS) {
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
  }
  return pg;
}

describe('M04.4C-C4.2 — Absolute UTC Auto-Stop (MARKETING_LEAD_ADS_LIVE_EXPIRES_AT) & E2E Recovery', () => {
  it('1. blocks Live processing when MARKETING_LEAD_ADS_LIVE_EXPIRES_AT is MISSING (fail-closed, 0 Meta calls)', async () => {
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
    });
    const win = evaluateLiveWindow(cfg);
    expect(win.status).toBe('MISSING');
    expect(win.allowed).toBe(false);
    expect(win.expired).toBe(true);
    expect(() => assertLiveWindowActive(cfg)).toThrow(/MARKETING_LEAD_ADS_LIVE_EXPIRES_AT/);

    const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: 'EAA_DUMMY_SECRET_123456789' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(provider.getLeadById({ leadgenId: '1155146997509754', pageId: '1353508414520413' }))
      .rejects.toMatchObject({ code: 'MARKETING_LEAD_ADS_LIVE_EXPIRES_AT_MISSING', statusCode: 503 });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const sandbox = await createLeadAdsWebhookSandboxApp({ config: cfg, provider, logger: () => {} });
    const res = await request(sandbox.app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.liveWindowStatus).toBe('MISSING');
    expect(res.body.liveWindowExpiresAt).toBeNull();
    expect(res.body.liveWindowExpired).toBe(true);
    expect(res.body.workerActive).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('EAA_DUMMY_SECRET_123456789');
    await sandbox.close();
  });

  it('2. blocks Live processing when MARKETING_LEAD_ADS_LIVE_EXPIRES_AT is INVALID (non-ISO or missing UTC timezone)', async () => {
    for (const badValue of ['not-a-date', '2026-12-15 12:00:00', '2026-12-15T12:00:00', '2026-99-99T00:00:00Z']) {
      const cfg = resolveLeadAdsConfig({
        MARKETING_LEAD_ADS_ENABLED: 'true',
        MARKETING_LEAD_ADS_PROVIDER: 'live',
        MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
        MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: badValue,
      });
      const win = evaluateLiveWindow(cfg);
      expect(win.status).toBe('INVALID');
      expect(win.allowed).toBe(false);
      expect(() => assertLiveWindowActive(cfg)).toThrow(/Некорректный формат/);

      const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: 'EAA_DUMMY_SECRET_123456789' });
      const sandbox = await createLeadAdsWebhookSandboxApp({ config: cfg, provider, logger: () => {} });
      const res = await request(sandbox.app).get('/health');
      expect(res.body.liveWindowStatus).toBe('INVALID');
      expect(res.body.workerActive).toBe(false);
      await sandbox.close();
    }
  });

  it('3. blocks Live processing when EXPIRED and NEVER extends deadline across container restarts, cold starts, or /health calls', async () => {
    const expiredIso = '2026-12-14T23:09:55.000Z';
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: expiredIso,
    });

    const getLeadSpy = vi.fn();
    const fakeLiveProvider = {
      getProviderId: () => 'LIVE_META_LEAD_ADS_PROVIDER',
      isMock: () => false,
      getLeadById: getLeadSpy,
    };

    // Container boot #1
    const boot1 = await createLeadAdsWebhookSandboxApp({ config: cfg, provider: fakeLiveProvider, logger: () => {} });
    const h1 = await request(boot1.app).get('/health');
    expect(h1.status).toBe(200);
    expect(h1.body.liveWindowStatus).toBe('EXPIRED');
    expect(h1.body.liveWindowExpiresAt).toBe(expiredIso);
    expect(h1.body.liveWindowExpired).toBe(true);
    expect(h1.body.workerActive).toBe(false);
    await expect(boot1.workerService.processNextJob()).rejects.toMatchObject({
      code: 'MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED',
      statusCode: 503,
    });
    await boot1.close();

    // Simulated Render Free Tier cold start / container restart (boot #2)
    const boot2 = await createLeadAdsWebhookSandboxApp({ config: cfg, provider: fakeLiveProvider, logger: () => {} });
    const h2 = await request(boot2.app).get('/health');
    const h3 = await request(boot2.app).get('/health');
    expect(h2.body.liveWindowExpiresAt).toBe(expiredIso);
    expect(h3.body.liveWindowExpiresAt).toBe(expiredIso);
    expect(h2.body.liveWindowStatus).toBe('EXPIRED');
    expect(h2.body.workerActive).toBe(false);
    expect(getLeadSpy).not.toHaveBeenCalled();
    await boot2.close();
  });

  it('4. executes controlled E2E recovery for Lead ID 1155146997509754 (NEEDS_REVIEW on dummy phone + strict deduplication)', async () => {
    const pg = await createIsolatedPg();
    const repo = new LeadQueueRepository(pg);
    const intake = new SandboxCrmIntakeService({ pgClient: pg });
    await intake.addManager({ projectId: 101, managerCode: 'PLAZA_M1', displayName: 'Менеджер TOZON PLAZA 1', isActive: true });
    await repo.upsertChannelBinding({
      projectId: 101,
      metaPageId: '1353508414520413',
      metaAdAccountId: '1487124836940471',
      metaFormId: '1097543083291122',
      slaFirstContactMinutes: 15,
    });

    const appSecret = 'c4_2_recovery_secret';
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
      MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS: '1353508414520413',
      MARKETING_LEAD_ADS_ALLOWED_FORM_IDS: '1097543083291122',
      META_LEAD_ADS_APP_SECRET: appSecret,
    });

    const liveFixtureProvider = {
      getProviderId: () => 'LIVE_META_LEAD_ADS_PROVIDER',
      isMock: () => false,
      getLeadById: vi.fn(async () => ({
        externalLeadId: '1155146997509754',
        createdTime: '2026-12-14T22:45:58+0000',
        pageId: '1353508414520413',
        formId: '1097543083291122',
        platform: 'UNKNOWN',
        isOrganic: true,
        fieldData: [
          { name: 'email', values: ['test@fb.com'] },
          { name: 'full_name', values: ['<test lead: dummy data for full_name>'] },
          { name: 'phone_number', values: ['<test lead: dummy data for phone_number>'] },
        ],
      })),
    };

    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider: liveFixtureProvider, config: cfg, crmIntakeAdapter: intake });

    const payload = {
      object: 'page',
      entry: [{
        id: '1353508414520413',
        changes: [{ field: 'leadgen', value: { leadgen_id: '1155146997509754', page_id: '1353508414520413', form_id: '1097543083291122' } }],
      }],
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const sig = computeMetaSignature256(raw, appSecret);

    // 1st delivery -> enqueued & processed -> NEEDS_REVIEW (phone validation NOT weakened)
    const first = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: sig, payload });
    expect(first.enqueued).toBe(1);
    expect(first.duplicates).toBe(0);

    const processed = await worker.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.intakeResult.intakeStatus).toBe('NEEDS_REVIEW');
    expect(liveFixtureProvider.getLeadById).toHaveBeenCalledTimes(1);

    // 2nd delivery of the SAME leadgen_id -> strictly deduplicated
    const second = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: sig, payload });
    expect(second.enqueued).toBe(0);
    expect(second.duplicates).toBe(1);

    const leadsCount = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads');
    expect(leadsCount.rows[0].cnt).toBe(1);

    await pg.close();
  });
});
