import { describe, expect, it, afterAll, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import express from 'express';
import { createLeadAdsWebhookSandboxApp } from '../leadAds/webhookSandboxServer.js';
import { computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { LeadRecoverySyncService } from '../leadAds/recoverySync.service.js';
import { MockMetaLeadAdsProvider } from '../leadAds/mockMetaLeadAds.provider.js';
import { createLeadAdsRouter } from '../leadAds/leadAds.router.js';
import { MetaLeadWebhookService } from '../leadAds/leadWebhook.service.js';
import { assertSafeMarketingSandboxDbUrl, classifySandboxDbError } from '../leadAds/postgresSandboxClient.js';
import { MarketingApiError } from '../errors/marketingErrors.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const M04_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
];

async function applyM04Migrations(pg) {
  for (const file of M04_MIGRATIONS) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
    await pg.exec(sql);
  }
}

const TEST_SECRET = 'm04_3_sandbox_app_secret_999';
const TEST_VERIFY = 'm04_3_sandbox_verify_token_999';

function makeConfig(overrides = {}) {
  return resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'false',
    MARKETING_LEAD_ADS_PROVIDER: 'mock',
    MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
    MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
    MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
    META_LEAD_ADS_APP_SECRET: TEST_SECRET,
    META_LEAD_ADS_VERIFY_TOKEN: TEST_VERIFY,
    META_API_VERSION: 'v27.0',
    ...overrides,
  });
}

function makeLeadgenPayload({ leadgenId, pageId = 'page_tozon_plaza', formId = 'form_36m', adId = 'ad_101', adsetId = 'adset_101' }) {
  return {
    object: 'page',
    entry: [{
      id: pageId,
      time: 1765578000,
      changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: leadgenId,
          page_id: pageId,
          form_id: formId,
          ad_id: adId,
          adgroup_id: adsetId,
          created_time: 1765578000,
        },
      }],
    }],
  };
}

const tempDirs = [];
afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle cleanup timing
    }
  }
});

describe('M04.3 — Persistent Lead Storage, Recovery & Database Security', () => {
  it('1 & 2. persists webhook events across full DB/server restart and deduplicates identical leadgen_id after restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tozon-m043-pglite-'));
    tempDirs.push(dataDir);

    // Boot #1: initialize persistent file-backed Postgres & receive event
    const pg1 = new PGlite(dataDir);
    await applyM04Migrations(pg1);

    const sandbox1 = await createLeadAdsWebhookSandboxApp({
      pgClient: pg1,
      config: makeConfig(),
      pilotBinding: {
        projectId: 3,
        metaPageId: 'page_tozon_plaza',
        metaAdAccountId: 'act_1487124836940471',
        metaFormId: 'form_36m',
      },
      logger: () => {},
    });

    const health1 = await request(sandbox1.app).get('/health');
    expect(health1.status).toBe(200);
    expect(health1.body.dbMode).toBe('PERSISTENT_POSTGRES_SANDBOX');
    expect(health1.body.ephemeralStorage).toBe(false);
    expect(health1.body.dbReachable).toBe(true);

    const payload = makeLeadgenPayload({ leadgenId: 'lead_persist_restart_001' });
    const rawStr = JSON.stringify(payload);
    const sig = computeMetaSignature256(Buffer.from(rawStr, 'utf8'), TEST_SECRET);

    const res1 = await request(sandbox1.app)
      .post('/api/marketing/webhooks/meta-leadgen')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(rawStr);

    expect(res1.status).toBe(200);
    expect(res1.body.data.enqueued).toBe(1);
    expect(res1.body.data.duplicates).toBe(0);

    // Simulate full process & database restart
    await pg1.close();

    // Boot #2: reopen the same persistent Postgres directory
    const pg2 = new PGlite(dataDir);
    const sandbox2 = await createLeadAdsWebhookSandboxApp({
      pgClient: pg2,
      config: makeConfig(),
      logger: () => {},
    });

    const storedAfterRestart = await pg2.query(
      `SELECT external_lead_id, project_id, meta_page_id, meta_form_id, meta_ad_id, meta_adset_id, status
       FROM public.mkt_lead_ingest_queue WHERE external_lead_id = $1`,
      ['lead_persist_restart_001'],
    );
    expect(storedAfterRestart.rows).toHaveLength(1);
    expect(Number(storedAfterRestart.rows[0].project_id)).toBe(3);
    expect(storedAfterRestart.rows[0].meta_form_id).toBe('form_36m');
    expect(storedAfterRestart.rows[0].meta_ad_id).toBe('ad_101');
    expect(storedAfterRestart.rows[0].status).toBe('RECEIVED');

    // Send exact same webhook again after restart -> must deduplicate via DB UNIQUE constraint
    const res2 = await request(sandbox2.app)
      .post('/api/marketing/webhooks/meta-leadgen')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(rawStr);

    expect(res2.status).toBe(200);
    expect(res2.body.data.enqueued).toBe(0);
    expect(res2.body.data.duplicates).toBe(1);

    const countRes = await pg2.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_ingest_queue');
    expect(countRes.rows[0].cnt).toBe(1);

    await pg2.close();
  });

  it('3. handles concurrent identical webhook deliveries atomically with exactly 1 insert and N-1 duplicates', async () => {
    const pg = new PGlite();
    await applyM04Migrations(pg);
    const sandbox = await createLeadAdsWebhookSandboxApp({
      pgClient: pg,
      config: makeConfig(),
      pilotBinding: { projectId: 3, metaPageId: 'page_tozon_plaza', metaFormId: 'form_36m' },
      logger: () => {},
    });

    const payload = makeLeadgenPayload({ leadgenId: 'lead_concurrent_race_001' });
    const rawStr = JSON.stringify(payload);
    const sig = computeMetaSignature256(Buffer.from(rawStr, 'utf8'), TEST_SECRET);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(sandbox.app)
          .post('/api/marketing/webhooks/meta-leadgen')
          .set('Content-Type', 'application/json')
          .set('X-Hub-Signature-256', sig)
          .send(rawStr),
      ),
    );

    expect(responses.every(r => r.status === 200)).toBe(true);
    const totalEnqueued = responses.reduce((sum, r) => sum + r.body.data.enqueued, 0);
    const totalDuplicates = responses.reduce((sum, r) => sum + r.body.data.duplicates, 0);
    expect(totalEnqueued).toBe(1);
    expect(totalDuplicates).toBe(4);

    const dbCount = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_ingest_queue');
    expect(dbCount.rows[0].cnt).toBe(1);
    await pg.close();
  });

  it('4 & 5. quarantines unknown page, then binds page to ЖК and replays into COMPLETED with attempt history', async () => {
    const pg = new PGlite();
    await applyM04Migrations(pg);
    const repo = new LeadQueueRepository(pg);
    const provider = new MockMetaLeadAdsProvider();
    const cfg = makeConfig();
    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider, config: cfg, workerId: 'worker-m043' });

    const payload = makeLeadgenPayload({ leadgenId: 'leadgen_synth_fb_001', pageId: 'page_unbound_999', formId: 'form_plaza_0pct_001' });
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const sig = computeMetaSignature256(raw, TEST_SECRET);

    const res = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: sig, payload });
    expect(res.quarantined).toBe(1);
    expect(res.events[0].status).toBe('QUARANTINED');
    const eventId = res.events[0].id;

    // Bind unknown page + form to Project 3 (TOZON PLAZA)
    await repo.upsertChannelBinding({
      projectId: 3,
      metaPageId: 'page_unbound_999',
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: 'form_plaza_0pct_001',
    });

    // Replay from quarantine as Admin
    const replayed = await worker.replayDeadLetter(eventId, { actorId: 1, allowedProjectIds: null });
    expect(replayed.status).toBe('RETRY_PENDING');
    expect(Number(replayed.project_id)).toBe(3);

    // Worker processes replayed event
    const processed = await worker.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.touchpoint).toBeTruthy();

    const attempts = await repo.listProcessingAttempts(eventId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].outcome).toBe('COMPLETED');
    expect(attempts[0].worker_id).toBe('worker-m043');

    await pg.close();
  });

  it('6. fails closed with HTTP 503 WEBHOOK_PERSISTENCE_FAILED (never 200) when DB is unavailable', async () => {
    const failingPgClient = {
      async query() {
        throw new Error('ECONNREFUSED postgresql://user:SUPER_SECRET_PASS@db.sandbox.supabase.co:6543/postgres');
      },
      async healthCheck() {
        return false;
      },
    };
    const logs = [];
    const sandbox = await createLeadAdsWebhookSandboxApp({
      pgClient: failingPgClient,
      config: makeConfig({ MARKETING_SANDBOX_DATABASE_URL: 'postgresql://user:SUPER_SECRET_PASS@db.sandbox.supabase.co:6543/postgres' }),
      logger: (e) => logs.push(e),
    });

    const healthRes = await request(sandbox.app).get('/health');
    expect(healthRes.status).toBe(503);
    expect(healthRes.body.ok).toBe(false);
    expect(healthRes.body.dbReachable).toBe(false);

    const payload = makeLeadgenPayload({ leadgenId: 'lead_db_down_001' });
    const rawStr = JSON.stringify(payload);
    const sig = computeMetaSignature256(Buffer.from(rawStr, 'utf8'), TEST_SECRET);

    const res = await request(sandbox.app)
      .post('/api/marketing/webhooks/meta-leadgen')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(rawStr);

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('WEBHOOK_PERSISTENCE_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('SUPER_SECRET_PASS');
    expect(JSON.stringify(logs)).not.toContain('SUPER_SECRET_PASS');
    expect(logs.some(l => l.event === 'WEBHOOK_PERSISTENCE_FAILED')).toBe(true);
  });

  it('7 & 8. recovers stuck leases, persists Recovery Sync checkpoints across restart, and tracks retry -> DLQ -> replay', async () => {
    const pg = new PGlite();
    await applyM04Migrations(pg);
    const repo = new LeadQueueRepository(pg);
    const cfg = makeConfig({ MARKETING_LEAD_ADS_MAX_ATTEMPTS: '2' });

    await repo.upsertChannelBinding({
      projectId: 3,
      metaPageId: 'page_tozon_plaza_001',
      metaFormId: 'form_plaza_0pct_001',
    });

    // Scenario 7A: Stuck job recovery
    const enqStuck = await repo.enqueueEvent({
      projectId: 3,
      externalLeadId: 'lead_stuck_lease_001',
      metaPageId: 'page_tozon_plaza_001',
      metaFormId: 'form_plaza_0pct_001',
    });
    await repo.claimNextJob({ workerId: 'crashed-worker', leaseSeconds: 10 });
    await pg.query(
      `UPDATE public.mkt_lead_ingest_queue SET lease_expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
      [enqStuck.event.id],
    );
    const recovered = await repo.recoverStuckJobs();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe('RETRY_PENDING');

    // Scenario 7B: Persistent Recovery Sync checkpoint survives service restart (controlled test clock inside 7-day window)
    const mockProvider = new MockMetaLeadAdsProvider();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00.000Z'));
    try {
      const sync1 = new LeadRecoverySyncService({ queueRepo: repo, provider: mockProvider, config: cfg });
      const syncReport1 = await sync1.syncForm({ metaPageId: 'page_tozon_plaza_001', formId: 'form_plaza_0pct_001' });
      expect(syncReport1.newEnqueued).toBeGreaterThan(0);
      expect(syncReport1.checkpointIso).toBeTruthy();

      // New RecoverySyncService instance (simulates process restart with empty in-memory Map)
      const sync2 = new LeadRecoverySyncService({ queueRepo: repo, provider: mockProvider, config: cfg });
      const persistedCheckpoint = await repo.getRecoveryCheckpoint({
        projectId: 3,
        metaPageId: 'page_tozon_plaza_001',
        metaFormId: 'form_plaza_0pct_001',
      });
      expect(persistedCheckpoint).toBe(syncReport1.checkpointIso);
      const syncReport2 = await sync2.syncForm({ metaPageId: 'page_tozon_plaza_001', formId: 'form_plaza_0pct_001' });
      expect(syncReport2.sinceIso).toBe(syncReport1.checkpointIso);
      expect(syncReport2.newEnqueued).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    // Scenario 8: Retryable failure -> attempt history -> DEAD_LETTER on max_attempts -> manual replay
    await pg.query(`DELETE FROM public.mkt_lead_ingest_queue`);
    const enqFail = await repo.enqueueEvent({
      projectId: 3,
      externalLeadId: 'leadgen_synth_fb_001',
      metaPageId: 'page_tozon_plaza_001',
      metaFormId: 'form_plaza_0pct_001',
      maxAttempts: 2,
    });
    const flakyProvider = {
      isMock: () => true,
      getProviderId: () => 'mock-flaky',
      async getLeadById() {
        throw new MarketingApiError('Meta Graph API temporary 502', { code: 'META_UPSTREAM_502', statusCode: 502, retryable: true });
      },
    };
    const flakyWorker = new LeadQueueWorkerService({ queueRepo: repo, provider: flakyProvider, config: cfg, workerId: 'w-flaky' });

    const attempt1 = await flakyWorker.processNextJob();
    expect(attempt1.outcome).toBe('RETRY_PENDING');

    await pg.query(`UPDATE public.mkt_lead_ingest_queue SET next_retry_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [enqFail.event.id]);
    const attempt2 = await flakyWorker.processNextJob();
    expect(attempt2.outcome).toBe('DEAD_LETTER');

    const attempts = await repo.listProcessingAttempts(enqFail.event.id);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].outcome).toBe('RETRY_SCHEDULED');
    expect(attempts[1].outcome).toBe('DEAD_LETTER');
    expect(attempts[1].error_code).toBe('META_UPSTREAM_502');

    // Manual replay resets to RETRY_PENDING and succeeds with healthy provider
    await flakyWorker.replayDeadLetter(enqFail.event.id, { actorId: 1, allowedProjectIds: [3] });
    const healthyWorker = new LeadQueueWorkerService({ queueRepo: repo, provider: mockProvider, config: cfg, workerId: 'w-healthy' });
    const attempt3 = await healthyWorker.processNextJob();
    expect(attempt3.outcome).toBe('COMPLETED');

    await pg.close();
  });

  it('9. enforces PostgreSQL RLS/FORCE RLS, revokes PUBLIC access, and blocks cross-project DLQ view & replay', async () => {
    const pg = new PGlite();
    await applyM04Migrations(pg);

    // Verify RLS + FORCE RLS on all 6 marketing lead tables
    const rlsRes = await pg.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN (
          'mkt_lead_channel_bindings',
          'mkt_lead_ingest_queue',
          'mkt_lead_touchpoints',
          'mkt_deal_attributions',
          'mkt_lead_processing_attempts',
          'mkt_lead_recovery_checkpoints'
        )
      ORDER BY relname
    `);
    expect(rlsRes.rows).toHaveLength(6);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    // Verify PUBLIC has zero privileges on queue table
    const privRes = await pg.query(`
      SELECT has_table_privilege('public', 'public.mkt_lead_ingest_queue', 'SELECT') AS pub_sel,
             has_table_privilege('public', 'public.mkt_lead_ingest_queue', 'INSERT') AS pub_ins,
             has_table_privilege('public', 'public.mkt_lead_processing_attempts', 'SELECT') AS att_sel
    `);
    expect(privRes.rows[0].pub_sel).toBe(false);
    expect(privRes.rows[0].pub_ins).toBe(false);
    expect(privRes.rows[0].att_sel).toBe(false);

    // Cross-project RBAC isolation on HTTP DLQ & Replay endpoints
    const repo = new LeadQueueRepository(pg);
    const cfg = makeConfig();
    const enqP4 = await repo.enqueueEvent({
      projectId: 4,
      externalLeadId: 'lead_project_4_dlq',
      metaPageId: 'page_other_project',
    });
    await pg.query(`UPDATE public.mkt_lead_ingest_queue SET status = 'DEAD_LETTER', dlq_reason = 'TEST' WHERE id = $1`, [enqP4.event.id]);

    const app = express();
    app.use((req, _res, next) => {
      req.user = req.headers['x-test-role'] === 'ADMIN'
        ? { id: 1, role: 'ADMIN', is_active: true, all_projects_access: true, permissions: ['*'] }
        : {
          id: 22,
          role: 'MARKETING_MANAGER',
          is_active: true,
          all_projects_access: false,
          allowed_project_ids: [3],
          permissions: ['marketing.leads.view', 'marketing.leads.manage'],
        };
      next();
    });
    const webhookService = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const workerService = new LeadQueueWorkerService({ queueRepo: repo, provider: new MockMetaLeadAdsProvider(), config: cfg });
    app.use('/api/marketing', createLeadAdsRouter({ webhookService, workerService, queueRepo: repo, logger: () => {} }));

    // Project-3 marketer sees 0 DLQ events from Project 4
    const dlqMarketer = await request(app).get('/api/marketing/lead-ads/dlq').set('x-test-role', 'MARKETER');
    expect(dlqMarketer.status).toBe(200);
    expect(dlqMarketer.body.data).toHaveLength(0);

    // Project-3 marketer CANNOT replay Project 4 DLQ event
    const replayMarketer = await request(app)
      .post(`/api/marketing/lead-ads/dlq/${enqP4.event.id}/replay`)
      .set('x-test-role', 'MARKETER');
    expect(replayMarketer.status).toBe(403);
    expect(replayMarketer.body.error.code).toBe('MARKETING_LEADS_PROJECT_FORBIDDEN');

    // Admin CAN view and replay Project 4 DLQ event
    const replayAdmin = await request(app)
      .post(`/api/marketing/lead-ads/dlq/${enqP4.event.id}/replay`)
      .set('x-test-role', 'ADMIN');
    expect(replayAdmin.status).toBe(200);
    expect(replayAdmin.body.data.status).toBe('RETRY_PENDING');

    await pg.close();
  });

  it('10. blocks Production TOZON CRM, POPUTKI.ONLINE, missing URI, and non-TLS remote DB URIs fail-closed', () => {
    expect(() => assertSafeMarketingSandboxDbUrl('')).toThrow(/FATAL_MARKETING_SANDBOX_DB_NOT_CONFIGURED|не задан/);

    expect(() =>
      assertSafeMarketingSandboxDbUrl('postgresql://postgres.yeslzrrcwgcqfxhgbrqk:MY_SECRET_PW@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require'),
    ).toThrow(/заблокировано/);

    // Verify password is NEVER leaked in error message
    try {
      assertSafeMarketingSandboxDbUrl('postgresql://postgres.yeslzrrcwgcqfxhgbrqk:MY_SECRET_PW@aws-0-eu-central-1.pooler.supabase.com:6543/postgres');
    } catch (err) {
      expect(err.code).toBe('FATAL_MARKETING_SANDBOX_PRODUCTION_DB_FORBIDDEN');
      expect(err.message).not.toContain('MY_SECRET_PW');
    }

    expect(() =>
      assertSafeMarketingSandboxDbUrl('postgresql://poputki_user:pass@aws-0-eu-central-1.pooler.supabase.com:6543/poputki_db?sslmode=require'),
    ).toThrow(/заблокировано/);

    expect(() =>
      assertSafeMarketingSandboxDbUrl('postgresql://postgres.sandboxref:pass@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=disable'),
    ).toThrow(/sslmode=disable/);

    const valid = assertSafeMarketingSandboxDbUrl(
      'postgresql://postgres.tozonmktsandbox:pass@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require',
    );
    expect(valid.host).toBe('aws-1-eu-central-1.pooler.supabase.com');
    expect(valid.port).toBe(6543);
    expect(valid.isLocalHost).toBe(false);

    // M04.3.1: Verify safe zero-secret DB diagnostic classification
    expect(classifySandboxDbError(
      { code: 'XX000', message: '(ENOTFOUND) tenant/user postgres.sxhbruwgjaeoritzpmkh not found' },
      { host: 'aws-0-eu-central-1.pooler.supabase.com', port: 6543 },
    )).toEqual({ errorCode: 'XX000', diagnosticCode: 'POOLER_TENANT_OR_SHARD_MISMATCH' });

    expect(classifySandboxDbError(
      { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND db.sxhbruwgjaeoritzpmkh.supabase.co' },
      { host: 'db.sxhbruwgjaeoritzpmkh.supabase.co', port: 5432 },
    )).toEqual({ errorCode: 'ENOTFOUND', diagnosticCode: 'DIRECT_HOST_IPV6_ONLY_USE_POOLER' });

    expect(classifySandboxDbError(
      { code: '28P01', message: 'password authentication failed for user "postgres"' },
      { host: 'aws-1-eu-central-1.pooler.supabase.com', port: 6543 },
    )).toEqual({ errorCode: '28P01', diagnosticCode: 'AUTH_FAILED_CHECK_PASSWORD_OR_URL_ENCODING' });

    // M04.3.2: Detect template brackets, double-encoding, and placeholder passwords without exposing secrets
    const bracketMeta = assertSafeMarketingSandboxDbUrl(
      'postgresql://postgres.sxhbruwgjaeoritzpmkh:[MySecret]@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require',
    );
    expect(bracketMeta.hasTemplateBrackets).toBe(true);
    expect(classifySandboxDbError({ code: '28P01', message: 'password authentication failed' }, bracketMeta))
      .toEqual({ errorCode: '28P01', diagnosticCode: 'PASSWORD_CONTAINS_TEMPLATE_BRACKETS' });

    const doubleEncodedMeta = assertSafeMarketingSandboxDbUrl(
      'postgresql://postgres.sxhbruwgjaeoritzpmkh:Abc%2540123@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require',
    );
    expect(doubleEncodedMeta.hasPossibleDoubleEncoding).toBe(true);
    expect(classifySandboxDbError({ code: '28P01', message: 'password authentication failed' }, doubleEncodedMeta))
      .toEqual({ errorCode: '28P01', diagnosticCode: 'PASSWORD_DOUBLE_URL_ENCODED' });
  });
});
