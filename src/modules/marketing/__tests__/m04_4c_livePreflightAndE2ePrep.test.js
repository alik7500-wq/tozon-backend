import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LiveMetaLeadAdsProvider,
  evaluateMetaPermissionScopes,
} from '../leadAds/liveMetaLeadAds.provider.js';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { LeadRecoverySyncService } from '../leadAds/recoverySync.service.js';
import { SandboxCrmIntakeService } from '../leadAds/sandboxCrmIntake.service.js';
import { MetaLeadWebhookService, computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const ALL_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
  '090_mkt_sandbox_crm_intake.sql',
];

let server;
let baseUrl;
const capturedMethods = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    capturedMethods.push(req.method);
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname.endsWith('/debug_token')) {
      res.end(JSON.stringify({
        data: {
          app_id: '1693612795557994',
          type: 'PAGE',
          is_valid: true,
          expires_at: 0,
          data_access_expires_at: 1797000000,
          scopes: ['leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list'],
        },
      }));
      return;
    }
    if (url.pathname.endsWith('/page_tozon_real/leadgen_forms')) {
      res.end(JSON.stringify({
        data: [{ id: 'form_tozon_live_001', name: 'TOZON PLAZA — Рассрочка 0%', status: 'ACTIVE', locale: 'ru_RU' }],
      }));
      return;
    }
    if (url.pathname.endsWith('/page_tozon_real/subscribed_apps')) {
      res.end(JSON.stringify({
        data: [{ id: '1693612795557994', name: 'TOZON AI Marketing', subscribed_fields: ['leadgen'] }],
      }));
      return;
    }
    if (url.pathname.endsWith('/page_tozon_real')) {
      res.end(JSON.stringify({ id: 'page_tozon_real', name: 'TOZON PLAZA' }));
      return;
    }
    if (url.pathname.endsWith('/lead_test_tool_001')) {
      // Realistic Meta Lead Ads Testing Tool response (no campaign_id / ad_id)
      res.end(JSON.stringify({
        id: 'lead_test_tool_001',
        created_time: '2026-12-14T06:00:00+0000',
        form_id: 'form_tozon_live_001',
        platform: 'fb',
        is_organic: false,
        field_data: [
          { name: 'full_name', values: ['Тест Лид Тозон'] },
          { name: 'phone_number', values: ['92 700 44 55'] },
          { name: 'забон', values: ['Тоҷикӣ'] },
        ],
      }));
      return;
    }
    if (url.pathname.endsWith('/form_tozon_live_001/leads')) {
      res.end(JSON.stringify({
        data: [{
          id: 'lead_test_tool_001',
          created_time: '2026-12-14T06:00:00+0000',
          form_id: 'form_tozon_live_001',
          platform: 'fb',
          is_organic: false,
          field_data: [
            { name: 'full_name', values: ['Тест Лид Тозон'] },
            { name: 'phone_number', values: ['92 700 44 55'] },
          ],
        }],
      }));
      return;
    }

    if (url.pathname.endsWith('/page_sysuser_direct') && url.searchParams.get('fields')?.includes('access_token')) {
      res.end(JSON.stringify({ id: 'page_sysuser_direct', name: 'TOZON PLAZA', access_token: 'EAA_RESOLVED_PAGE_TOKEN_XYZ999' }));
      return;
    }
    if (url.pathname.endsWith('/page_sysuser_direct/leadgen_forms')) {
      if (req.headers.authorization !== 'Bearer EAA_RESOLVED_PAGE_TOKEN_XYZ999') {
        res.statusCode = 400;
        res.end(JSON.stringify({
          error: {
            message: '(#210) A page access token is required to request this resource.',
            type: 'OAuthException',
            code: 210,
            error_subcode: 1234,
            fbtrace_id: 'AbCdEfTrace210',
          },
        }));
        return;
      }
      res.end(JSON.stringify({ data: [] })); // empty data array handled cleanly
      return;
    }
    if (url.pathname.endsWith('/page_sysuser_fallback') && url.searchParams.get('fields')?.includes('access_token')) {
      res.end(JSON.stringify({ id: 'page_sysuser_fallback', name: 'TOZON PLAZA Fallback' })); // no access_token -> triggers /me/accounts fallback
      return;
    }
    if (url.pathname.endsWith('/me/accounts')) {
      res.end(JSON.stringify({
        data: [{ id: 'page_sysuser_fallback', name: 'TOZON PLAZA Fallback', access_token: 'EAA_FALLBACK_PAGE_TOKEN_888' }],
      }));
      return;
    }
    if (url.pathname.endsWith('/page_sysuser_fallback/subscribed_apps')) {
      if (req.headers.authorization !== 'Bearer EAA_FALLBACK_PAGE_TOKEN_888') {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { code: 210, message: 'A page access token is required', fbtrace_id: 'TraceFallback' } }));
        return;
      }
      res.end(JSON.stringify({ data: [] })); // empty subscribed_apps handled cleanly
      return;
    }
    if (url.pathname.endsWith('/page_unexpected_html')) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html');
      res.end('<html>Bad Gateway</html>');
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { code: 100, message: 'Not found' } }));
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/v27.0`;
});

afterAll(async () => {
  if (server) await new Promise(r => server.close(r));
});

describe('M04.4C — C1 Preflight, Permission Policy & Controlled Live E2E / Recovery Prep', () => {
  it('1. evaluates Meta permission scopes strictly (mandatory vs forbidden ads_management / business_management)', () => {
    const ok = evaluateMetaPermissionScopes(['leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list']);
    expect(ok.ready).toBe(true);
    expect(ok.missingMandatory).toEqual([]);
    expect(ok.presentForbidden).toEqual([]);

    const missing = evaluateMetaPermissionScopes(['pages_manage_metadata', 'pages_show_list']);
    expect(missing.ready).toBe(false);
    expect(missing.missingMandatory).toEqual(['leads_retrieval', 'pages_manage_ads', 'pages_read_engagement']);

    const forbidden = evaluateMetaPermissionScopes([
      'leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list', 'ads_management',
    ]);
    expect(forbidden.ready).toBe(false);
    expect(forbidden.presentForbidden).toEqual(['ads_management']);
  });

  it('2. executes C1 read-only preflight methods (debug_token, Page ownership, leadgen_forms, subscribed_apps) GET-only', async () => {
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      META_API_VERSION: 'v27.0',
    });
    const provider = new LiveMetaLeadAdsProvider({
      config: cfg,
      pageAccessToken: 'EAA_TEST_PAGE_TOKEN_1234567890',
      baseUrl,
    });

    const tokenInfo = await provider.inspectTokenScopes({ appId: '1693612795557994', appSecret: 'TEST_APP_SECRET_999' });
    expect(tokenInfo.isValid).toBe(true);
    expect(tokenInfo.type).toBe('PAGE');
    expect(tokenInfo.neverExpires).toBe(true);
    expect(tokenInfo.policyEval.ready).toBe(true);

    const pageInfo = await provider.validateConnection({ pageId: 'page_tozon_real' });
    expect(pageInfo).toEqual({ connected: true, isMock: false, pageId: 'page_tozon_real', pageName: 'TOZON PLAZA' });

    const forms = await provider.listPageLeadForms({ pageId: 'page_tozon_real' });
    expect(forms).toHaveLength(1);
    expect(forms[0].formId).toBe('form_tozon_live_001');

    const sub = await provider.checkLeadgenSubscription({ pageId: 'page_tozon_real', appId: '1693612795557994' });
    expect(sub.appSubscribed).toBe(true);
    expect(sub.leadgenSubscribed).toBe(true);

    expect(capturedMethods.every(m => m === 'GET')).toBe(true);
  });

  it('3. verifies full C2–C4 pipeline via local Mock Graph v27.0 server (binding -> Webhook -> LiveProvider -> Normalizer -> SandboxCRM -> RecoverySync dedup)', async () => {
    const pg = new PGlite();
    for (const f of ALL_MIGRATIONS) {
      await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
    }

    const repo = new LeadQueueRepository(pg);
    const intake = new SandboxCrmIntakeService({ pgClient: pg });
    await intake.addManager({ projectId: 3, managerCode: 'PLAZA_M1', displayName: 'Менеджер TOZON PLAZA 1', isActive: true });
    await repo.upsertChannelBinding({
      projectId: 3,
      metaPageId: 'page_tozon_real',
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: 'form_tozon_live_001',
      slaFirstContactMinutes: 15,
    });

    const appSecret = 'TEST_APP_SECRET_M044C';
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
      META_LEAD_ADS_APP_SECRET: appSecret,
      META_API_VERSION: 'v27.0',
    });

    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const provider = new LiveMetaLeadAdsProvider({
      config: cfg,
      pageAccessToken: 'EAA_TEST_PAGE_TOKEN_1234567890',
      baseUrl,
    });
    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider, config: cfg, crmIntakeAdapter: intake });
    const recovery = new LeadRecoverySyncService({ queueRepo: repo, provider, config: cfg });

    // C3: Signed webhook -> Queue -> LiveMetaLeadAdsProvider -> Normalizer -> SandboxCRM
    const payload = {
      object: 'page',
      entry: [{
        id: 'page_tozon_real',
        changes: [{ field: 'leadgen', value: { leadgen_id: 'lead_test_tool_001', page_id: 'page_tozon_real', form_id: 'form_tozon_live_001' } }],
      }],
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const sig = computeMetaSignature256(raw, appSecret);
    const whRes = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: sig, payload });
    expect(whRes.enqueued).toBe(1);

    const processed = await worker.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.normalizedLead.contact.phoneE164).toBe('+992927004455');
    expect(processed.normalizedLead.contact.preferredLanguage).toBe('tg');
    expect(processed.intakeResult.action).toBe('CREATE_CONTACT_AND_LEAD');
    expect(processed.intakeResult.intakeStatus).toBe('ASSIGNED');

    // C4: Recovery Sync must deduplicate the already-ingested lead and persist checkpoint
    const syncRes = await recovery.syncForm({ metaPageId: 'page_tozon_real', formId: 'form_tozon_live_001', windowDays: 1, maxPages: 1 });
    expect(syncRes.fetchedTotal).toBe(1);
    expect(syncRes.newEnqueued).toBe(0);
    expect(syncRes.duplicates).toBe(1);
    expect(syncRes.checkpointIso).toBeTruthy();

    await pg.close();
  });

  it('4. exchanges SYSTEM_USER token -> Page Access Token (direct + /me/accounts fallback), handles empty arrays & emits zero-secret metaDiagnostics', async () => {
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      META_API_VERSION: 'v27.0',
    });

    // A) Calling page-only endpoint directly with SYSTEM_USER token -> PAGE_TOKEN_REQUIRED (210) with fbtraceId & subcode
    const rawSysProvider = new LiveMetaLeadAdsProvider({
      config: cfg,
      pageAccessToken: 'EAA_SYSTEM_USER_SECRET_TOKEN_111',
      baseUrl,
    });
    try {
      await rawSysProvider.listPageLeadForms({ pageId: 'page_sysuser_direct' });
      expect.unreachable('Should have thrown PAGE_TOKEN_REQUIRED');
    } catch (err) {
      expect(err.code).toBe('PAGE_TOKEN_REQUIRED');
      expect(err.metaDiagnostics.httpStatus).toBe(400);
      expect(err.metaDiagnostics.metaCode).toBe(210);
      expect(err.metaDiagnostics.metaSubcode).toBe(1234);
      expect(err.metaDiagnostics.fbtraceId).toBe('AbCdEfTrace210');
      expect(JSON.stringify(err.metaDiagnostics)).not.toContain('EAA_SYSTEM_USER_SECRET_TOKEN_111');
    }

    // B) Exchanging SYSTEM_USER token via /{page_id}?fields=id,name,access_token -> succeeds and handles empty data: []
    const exch = await rawSysProvider.resolvePageAccessToken({ pageId: 'page_sysuser_direct' });
    expect(exch).toEqual({
      resolved: true,
      tokenSource: 'PAGE_NODE_EXCHANGE',
      pageId: 'page_sysuser_direct',
      pageName: 'TOZON PLAZA',
    });
    expect(JSON.stringify(exch)).not.toContain('EAA_RESOLVED_PAGE_TOKEN_XYZ999');
    const emptyForms = await rawSysProvider.listPageLeadForms({ pageId: 'page_sysuser_direct' });
    expect(emptyForms).toEqual([]);

    // C) Fallback exchange via /me/accounts + empty subscribed_apps
    const fallbackProvider = new LiveMetaLeadAdsProvider({
      config: cfg,
      pageAccessToken: 'EAA_SYSTEM_USER_SECRET_TOKEN_222',
      baseUrl,
    });
    const exchFb = await fallbackProvider.resolvePageAccessToken({ pageId: 'page_sysuser_fallback' });
    expect(exchFb.resolved).toBe(true);
    expect(exchFb.tokenSource).toBe('ME_ACCOUNTS_EXCHANGE');
    const emptySub = await fallbackProvider.checkLeadgenSubscription({ pageId: 'page_sysuser_fallback', appId: '1693612795557994' });
    expect(emptySub.appSubscribed).toBe(false);
    expect(emptySub.leadgenSubscribed).toBe(false);

    // D) Non-JSON unexpected response emits safe metaDiagnostics
    try {
      await fallbackProvider.validateConnection({ pageId: 'page_unexpected_html' });
      expect.unreachable('Should have thrown INVALID_RESPONSE');
    } catch (err) {
      expect(err.code).toBe('INVALID_RESPONSE');
      expect(err.metaDiagnostics.metaType).toBe('NON_JSON_BODY');
    }

    expect(capturedMethods.every(m => m === 'GET')).toBe(true);
  });

  it('5. enforces MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS and MARKETING_LEAD_ADS_ALLOWED_FORM_IDS defense-in-depth allowlist', async () => {
    const pg = new PGlite();
    for (const f of ALL_MIGRATIONS) {
      await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
    }
    const repo = new LeadQueueRepository(pg);
    await repo.upsertChannelBinding({
      projectId: 101,
      metaPageId: '1353508414520413',
      metaAdAccountId: '1487124836940471',
      metaFormId: null,
      slaFirstContactMinutes: 15,
    });

    const appSecret = 'test_c3_allowlist_secret';
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
      META_LEAD_ADS_APP_SECRET: appSecret,
      MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS: '1353508414520413',
      MARKETING_LEAD_ADS_ALLOWED_FORM_IDS: 'form_allowed_001',
    });
    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });

    const send = async (leadgenId, pageId, formId) => {
      const payload = {
        object: 'page',
        entry: [{ id: pageId, changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: pageId, form_id: formId } }] }],
      };
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      return webhook.receiveWebhook({ rawBody: raw, signatureHeader: computeMetaSignature256(raw, appSecret), payload });
    };

    const allowed = await send('lead_allow_1', '1353508414520413', 'form_allowed_001');
    expect(allowed.enqueued).toBe(1);
    expect(allowed.quarantined).toBe(0);

    const wrongForm = await send('lead_deny_form_1', '1353508414520413', 'form_unknown_999');
    expect(wrongForm.enqueued).toBe(0);
    expect(wrongForm.quarantined).toBe(1);
    expect(wrongForm.events[0].quarantineReason).toBe('ALLOWLIST_FORM_DENIED:form_unknown_999');

    const wrongPage = await send('lead_deny_page_1', '9999999999999999', 'form_allowed_001');
    expect(wrongPage.enqueued).toBe(0);
    expect(wrongPage.quarantined).toBe(1);
    expect(wrongPage.events[0].quarantineReason).toBe('ALLOWLIST_PAGE_DENIED:9999999999999999');

    await pg.close();
  });

  it('6. verifies C4 readiness: TOZON PLAZA form (1097543083291122) fields, missing phone -> NEEDS_REVIEW & DB outage fail-closed 503', async () => {
    const pg = new PGlite();
    for (const f of ALL_MIGRATIONS) {
      await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
    }
    const repo = new LeadQueueRepository(pg);
    const intake = new SandboxCrmIntakeService({ pgClient: pg });
    await intake.addManager({ projectId: 3, managerCode: 'PLAZA_C4_M1', displayName: 'Менеджер C4', isActive: true });
    await repo.upsertChannelBinding({
      projectId: 3,
      metaPageId: '1353508414520413',
      metaAdAccountId: '1487124836940471',
      metaFormId: '1097543083291122',
      slaFirstContactMinutes: 15,
    });

    const appSecret = 'test_c4_secret';
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
      META_LEAD_ADS_APP_SECRET: appSecret,
      MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS: '1353508414520413',
      MARKETING_LEAD_ADS_ALLOWED_FORM_IDS: '1097543083291122',
    });

    // Simulate Meta Lead Ads Testing Tool dummy phone (missing valid phone -> NEEDS_REVIEW, never 500)
    const dummyProvider = {
      getProviderId: () => 'MOCK_C4_TEST_TOOL',
      isMock: () => false,
      getLeadById: async () => ({
        externalLeadId: 'lead_dummy_missing_phone',
        createdTime: '2026-12-15T02:00:00+05:00',
        pageId: '1353508414520413',
        formId: '1097543083291122',
        platform: 'fb',
        fieldData: [
          { name: 'full_name', values: ['<test lead: dummy data for full_name>'] },
          { name: 'email', values: ['test@fb.com'] },
          { name: 'phone_number', values: ['<test lead: dummy data for phone_number>'] },
        ],
      }),
    };

    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider: dummyProvider, config: cfg, crmIntakeAdapter: intake });
    const payload = {
      object: 'page',
      entry: [{ id: '1353508414520413', changes: [{ field: 'leadgen', value: { leadgen_id: 'lead_dummy_missing_phone', page_id: '1353508414520413', form_id: '1097543083291122' } }] }],
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const enq = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: computeMetaSignature256(raw, appSecret), payload });
    expect(enq.enqueued).toBe(1);

    const processed = await worker.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.intakeResult.intakeStatus).toBe('NEEDS_REVIEW');

    // Negative test #7: Sandbox DB outage -> Webhook MUST fail-closed with 503 WEBHOOK_PERSISTENCE_FAILED
    const brokenRepo = {
      resolveActiveBinding: async () => ({ status: 'MATCHED', binding: { id: 1, project_id: 3 } }),
      enqueueEvent: async () => { throw new Error('ECONNREFUSED sandbox db offline'); },
    };
    const brokenWebhook = new MetaLeadWebhookService({ queueRepo: brokenRepo, config: cfg, logger: () => {} });
    await expect(
      brokenWebhook.receiveWebhook({ rawBody: raw, signatureHeader: computeMetaSignature256(raw, appSecret), payload })
    ).rejects.toMatchObject({ code: 'WEBHOOK_PERSISTENCE_FAILED', statusCode: 503 });

    // Absolute UTC MARKETING_LEAD_ADS_LIVE_EXPIRES_AT auto-stop (survives restart/cold start)
    const expiredCfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2020-01-01T00:00:00Z',
    });
    const expiredWorker = new LeadQueueWorkerService({
      queueRepo: repo,
      provider: dummyProvider,
      config: expiredCfg,
      crmIntakeAdapter: intake,
    });
    await expect(expiredWorker.processNextJob()).rejects.toMatchObject({
      code: 'MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED',
      statusCode: 503,
    });

    await pg.close();
  });
});
