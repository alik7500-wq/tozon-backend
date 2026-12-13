import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import request from 'supertest';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { MetaLeadWebhookService, computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { LeadRecoverySyncService } from '../leadAds/recoverySync.service.js';
import { MockMetaLeadAdsProvider } from '../leadAds/mockMetaLeadAds.provider.js';
import { SandboxCrmIntakeService, calculateAsiaDushanbeSlaDueAt } from '../leadAds/sandboxCrmIntake.service.js';
import { createLeadAdsRouter } from '../leadAds/leadAds.router.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const ALL_M04_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
  '090_mkt_sandbox_crm_intake.sql',
];

async function initSandboxDb() {
  const pg = new PGlite();
  for (const file of ALL_M04_MIGRATIONS) {
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
  }
  return pg;
}

const TEST_SECRET = 'm044a_test_app_secret_777';
const TEST_VERIFY = 'm044a_test_verify_token_777';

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

function makeLeadgenBody({ leadgenId, pageId, formId, adId = 'ad_01', adsetId = 'adset_01' }) {
  return JSON.stringify({
    object: 'page',
    entry: [{
      id: pageId,
      time: 1765660000,
      changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: leadgenId,
          page_id: pageId,
          form_id: formId,
          ad_id: adId,
          adgroup_id: adsetId,
          created_time: 1765660000,
        },
      }],
    }],
  });
}

function mountTestApp({ pg, cfg, provider, triggerMinIntervalMs = 0, logs = [] }) {
  const queueRepo = new LeadQueueRepository(pg);
  const sandboxIntakeService = new SandboxCrmIntakeService({ pgClient: pg });
  const webhookService = new MetaLeadWebhookService({ queueRepo, config: cfg, logger: e => logs.push(e) });
  const workerService = new LeadQueueWorkerService({
    queueRepo,
    provider,
    config: cfg,
    workerId: 'm044a-worker',
    crmIntakeAdapter: sandboxIntakeService,
  });
  const recoveryService = new LeadRecoverySyncService({ queueRepo, provider, config: cfg });

  const app = express();
  app.use((req, _res, next) => {
    const role = req.headers['x-test-role'];
    if (role === 'ADMIN') {
      req.user = { id: 1, role: 'ADMIN', is_active: true, all_projects_access: true, permissions: ['*'] };
    } else if (role === 'P3_MANAGER') {
      req.user = {
        id: 30,
        role: 'MARKETING_MANAGER',
        is_active: true,
        all_projects_access: false,
        allowed_project_ids: [3],
        permissions: ['marketing.leads.view', 'marketing.leads.manage'],
      };
    } else if (role === 'CASHIER') {
      req.user = { id: 99, role: 'CASHIER', is_active: true, all_projects_access: false, allowed_project_ids: [3], permissions: [] };
    }
    next();
  });

  app.use('/api/marketing', createLeadAdsRouter({
    webhookService,
    workerService,
    queueRepo,
    recoveryService,
    sandboxIntakeService,
    triggerMinIntervalMs,
    logger: e => logs.push(e),
  }));

  return { app, queueRepo, sandboxIntakeService, webhookService, workerService, recoveryService };
}

describe('M04.4A — Lead Processing & Isolated Sandbox CRM Integration', () => {
  it('1. verifies migration 090, rollback, idempotent re-run, RLS + FORCE RLS & REVOKE PUBLIC', async () => {
    const pg = await initSandboxDb();

    const rlsRes = await pg.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity,
             has_table_privilege('public', oid, 'SELECT') AS pub_sel,
             has_table_privilege('public', oid, 'INSERT') AS pub_ins
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN ('mkt_sandbox_contacts', 'mkt_sandbox_managers', 'mkt_sandbox_leads', 'mkt_lead_binding_audit_log')
      ORDER BY relname
    `);
    expect(rlsRes.rows).toHaveLength(4);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
      expect(row.pub_sel).toBe(false);
      expect(row.pub_ins).toBe(false);
    }

    // Safe rollback + idempotent re-apply
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, '090_mkt_sandbox_crm_intake.down.sql'), 'utf8'));
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, '090_mkt_sandbox_crm_intake.sql'), 'utf8'));
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, '090_mkt_sandbox_crm_intake.sql'), 'utf8'));

    await pg.close();
  });

  it('2. manages channel bindings via GET/POST/PATCH with conflict protection, audit log & cross-project RBAC', async () => {
    const pg = await initSandboxDb();
    const { app, queueRepo } = mountTestApp({ pg, cfg: makeConfig(), provider: new MockMetaLeadAdsProvider() });

    // Create binding for Project 3
    const createP3 = await request(app)
      .post('/api/marketing/lead-ads/bindings')
      .set('x-test-role', 'P3_MANAGER')
      .send({ projectId: 3, metaPageId: 'page_plaza_001', metaFormId: 'form_36m', slaFirstContactMinutes: 20 });
    expect(createP3.status).toBe(201);
    const bindingId = createP3.body.data.id;

    // Duplicate active binding conflict -> 409
    const dupConflict = await request(app)
      .post('/api/marketing/lead-ads/bindings')
      .set('x-test-role', 'ADMIN')
      .send({ projectId: 3, metaPageId: 'page_plaza_001', metaFormId: 'form_36m' });
    expect(dupConflict.status).toBe(409);
    expect(dupConflict.body.error.code).toBe('MARKETING_BINDING_CONFLICT');

    // Project-3 manager CANNOT create binding for Project 4 -> 403
    const crossCreate = await request(app)
      .post('/api/marketing/lead-ads/bindings')
      .set('x-test-role', 'P3_MANAGER')
      .send({ projectId: 4, metaPageId: 'page_tower_002' });
    expect(crossCreate.status).toBe(403);
    expect(crossCreate.body.error.code).toBe('MARKETING_LEADS_PROJECT_FORBIDDEN');

    // Admin creates Project 4 binding; Project-3 manager only sees Project 3 in GET
    const createP4 = await request(app)
      .post('/api/marketing/lead-ads/bindings')
      .set('x-test-role', 'ADMIN')
      .send({ projectId: 4, metaPageId: 'page_tower_002' });
    expect(createP4.status).toBe(201);

    const listP3 = await request(app).get('/api/marketing/lead-ads/bindings').set('x-test-role', 'P3_MANAGER');
    expect(listP3.status).toBe(200);
    expect(listP3.body.data).toHaveLength(1);
    expect(Number(listP3.body.data[0].project_id)).toBe(3);

    // Deactivate & reactivate via PATCH + check audit trail
    const patchOff = await request(app)
      .patch(`/api/marketing/lead-ads/bindings/${bindingId}`)
      .set('x-test-role', 'P3_MANAGER')
      .send({ isActive: false });
    expect(patchOff.status).toBe(200);
    expect(patchOff.body.data.is_active).toBe(false);

    const patchOn = await request(app)
      .patch(`/api/marketing/lead-ads/bindings/${bindingId}`)
      .set('x-test-role', 'P3_MANAGER')
      .send({ isActive: true, slaFirstContactMinutes: 10 });
    expect(patchOn.status).toBe(200);
    expect(patchOn.body.data.is_active).toBe(true);
    expect(patchOn.body.data.sla_first_contact_minutes).toBe(10);

    const audit = await queueRepo.listBindingAuditLog(bindingId);
    expect(audit.map(a => a.action)).toEqual(['ACTIVATED', 'DEACTIVATED', 'CREATED']);

    await pg.close();
  });

  it('3. executes E2E RU/TG normalizer, Round-Robin (excluding inactive), Asia/Dushanbe SLA, dedup & cross-project leads', async () => {
    const pg = await initSandboxDb();
    const provider = new MockMetaLeadAdsProvider({
      leadsById: {
        lead_ru_001: {
          externalLeadId: 'lead_ru_001',
          platform: 'fb',
          createdTime: '2026-12-14T05:00:00.000Z', // 10:00 Asia/Dushanbe
          pageId: 'page_plaza',
          formId: 'form_plaza',
          adId: 'ad_01',
          adsetId: 'adset_01',
          campaignId: 'camp_01',
          fieldData: [
            { name: 'фио', values: ['Синтетический Клиент Один'] },
            { name: 'телефон', values: ['92 700 11 11'] },
            { name: 'язык', values: ['Русский'] },
            { name: 'количество_комнат', values: ['2 комнаты'] },
            { name: 'бюджет', values: ['40 000 USD'] },
            { name: 'способ_оплаты', values: ['Рассрочка'] },
            { name: 'первоначальный_взнос', values: ['0%'] },
            { name: 'срок_рассрочки', values: ['36 месяцев'] },
          ],
        },
        lead_tg_repeat_002: {
          externalLeadId: 'lead_tg_repeat_002',
          platform: 'ig',
          createdTime: '2026-12-14T06:00:00.000Z',
          pageId: 'page_plaza',
          formId: 'form_plaza',
          adId: 'ad_02',
          adsetId: 'adset_02',
          campaignId: 'camp_02',
          fieldData: [
            { name: 'ному_насаб', values: ['Харидори Санҷишӣ Якум'] },
            { name: 'рақами_телефон', values: ['+992927001111'] }, // Same person, repeat touchpoint in Project 3!
            { name: 'забон', values: ['Тоҷикӣ'] },
          ],
        },
        lead_cross_project_003: {
          externalLeadId: 'lead_cross_project_003',
          platform: 'fb',
          createdTime: '2026-12-14T07:00:00.000Z',
          pageId: 'page_tower',
          formId: 'form_tower',
          adId: 'ad_tower_1',
          adsetId: 'adset_tower_1',
          campaignId: 'camp_tower_1',
          fieldData: [
            { name: 'full_name', values: ['Синтетический Клиент Один'] },
            { name: 'phone_number', values: ['+992927001111'] }, // Same contact, DIFFERENT ЖК (Project 4)!
          ],
        },
        lead_second_client_004: {
          externalLeadId: 'lead_second_client_004',
          platform: 'fb',
          createdTime: '2026-12-14T08:00:00.000Z',
          pageId: 'page_plaza',
          formId: 'form_plaza',
          adId: 'ad_03',
          adsetId: 'adset_01',
          campaignId: 'camp_01',
          fieldData: [
            { name: 'ному_насаб', values: ['Харидори Санҷишӣ Дуюм'] },
            { name: 'рақами_телефон', values: ['927002222'] },
            { name: 'буҷа', values: ['55 000 USD'] },
            { name: 'тарзи_пардохт', values: ['Пардохти қисм ба қисм'] },
          ],
        },
        lead_ambiguous_phone_005: {
          externalLeadId: 'lead_ambiguous_phone_005',
          platform: 'ig',
          createdTime: '2026-12-14T09:00:00.000Z',
          pageId: 'page_plaza',
          formId: 'form_plaza',
          adId: 'ad_04',
          fieldData: [
            { name: 'full_name', values: ['Foreign Ambiguous'] },
            { name: 'phone_number', values: ['9161234567'] }, // 10-digit without + -> AMBIGUOUS_FOREIGN -> NEEDS_REVIEW
          ],
        },
      },
    });

    const logs = [];
    const { app, sandboxIntakeService } = mountTestApp({ pg, cfg: makeConfig(), provider, logs });

    // Setup bindings for Project 3 (TOZON PLAZA) and Project 4 (TOZON TOWER)
    await request(app).post('/api/marketing/lead-ads/bindings').set('x-test-role', 'ADMIN')
      .send({ projectId: 3, metaPageId: 'page_plaza', metaFormId: 'form_plaza', slaFirstContactMinutes: 15 });
    await request(app).post('/api/marketing/lead-ads/bindings').set('x-test-role', 'ADMIN')
      .send({ projectId: 4, metaPageId: 'page_tower', metaFormId: 'form_tower', slaFirstContactMinutes: 30 });

    // Seed Project 3 managers: 2 active + 1 inactive; Project 4: 0 active managers (unassigned queue test)
    const mgr1 = await sandboxIntakeService.addManager({ projectId: 3, managerCode: 'MGR_P3_01', displayName: 'Менеджер Санҷишӣ 1', isActive: true });
    const mgr2 = await sandboxIntakeService.addManager({ projectId: 3, managerCode: 'MGR_P3_02', displayName: 'Менеджер Санҷишӣ 2', isActive: true });
    const mgrInactive = await sandboxIntakeService.addManager({ projectId: 3, managerCode: 'MGR_P3_OFF', displayName: 'Неактивный', isActive: false });

    const sendSignedWebhook = async (spec) => {
      const bodyStr = makeLeadgenBody(spec);
      const sig = computeMetaSignature256(Buffer.from(bodyStr, 'utf8'), TEST_SECRET);
      return request(app)
        .post('/api/marketing/webhooks/meta-leadgen')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(bodyStr);
    };

    for (const item of [
      { leadgenId: 'lead_ru_001', pageId: 'page_plaza', formId: 'form_plaza' },
      { leadgenId: 'lead_tg_repeat_002', pageId: 'page_plaza', formId: 'form_plaza' },
      { leadgenId: 'lead_cross_project_003', pageId: 'page_tower', formId: 'form_tower' },
      { leadgenId: 'lead_second_client_004', pageId: 'page_plaza', formId: 'form_plaza' },
      { leadgenId: 'lead_ambiguous_phone_005', pageId: 'page_plaza', formId: 'form_plaza' },
    ]) {
      const r = await sendSignedWebhook(item);
      expect(r.status).toBe(200);
      expect(r.body.data.enqueued).toBe(1);
    }

    // Process all 5 queued events via controlled POST /worker/run-once
    const run1 = await request(app).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(run1.status).toBe(200);
    expect(run1.body.data.outcome).toBe('COMPLETED');
    expect(run1.body.data.intakeAction).toBe('CREATE_CONTACT_AND_LEAD');

    const run2 = await request(app).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(run2.body.data.intakeAction).toBe('APPEND_REPEAT_TOUCHPOINT');
    expect(run2.body.data.crmLeadId).toBe(run1.body.data.crmLeadId); // Same lead, no duplicate!

    const run3 = await request(app).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(run3.body.data.intakeAction).toBe('CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT');
    expect(run3.body.data.intakeStatus).toBe('UNASSIGNED_NO_MANAGER'); // Project 4 has 0 managers -> unassigned queue

    const run4 = await request(app).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(run4.body.data.intakeAction).toBe('CREATE_CONTACT_AND_LEAD');

    const run5 = await request(app).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(run5.body.data.intakeStatus).toBe('NEEDS_REVIEW'); // Ambiguous 10-digit phone -> NEEDS_REVIEW

    // Verify contacts: exactly 2 contacts (client 1 reused across repeat & cross-project, client 2, 0 broken contact for ambiguous)
    const contacts = await pg.query('SELECT id, phone_e164 FROM public.mkt_sandbox_contacts ORDER BY id');
    expect(contacts.rows).toHaveLength(2);
    expect(contacts.rows.map(c => c.phone_e164)).toEqual(['+992927001111', '+992927002222']);

    // Verify lead 1 preserved manager, first/last attribution, and extracted RU fields
    const lead1Row = (await pg.query('SELECT * FROM public.mkt_sandbox_leads WHERE id = $1', [run1.body.data.crmLeadId])).rows[0];
    expect(Number(lead1Row.assigned_manager_id)).toBe(Number(mgr1.id));
    expect(Number(lead1Row.touchpoint_count)).toBe(2);
    expect(lead1Row.first_campaign_id).toBe('camp_01');
    expect(lead1Row.last_campaign_id).toBe('camp_02');
    expect(lead1Row.interested_rooms).toBe('2 комнаты');
    expect(lead1Row.budget_text).toBe('40 000 USD');
    expect(lead1Row.payment_method).toBe('Рассрочка');
    expect(lead1Row.down_payment_text).toBe('0%');
    expect(lead1Row.payment_term_text).toBe('36 месяцев');

    // Verify Round-Robin assigned mgr2 to client 2 and NEVER assigned inactive manager
    const lead4Row = (await pg.query('SELECT * FROM public.mkt_sandbox_leads WHERE id = $1', [run4.body.data.crmLeadId])).rows[0];
    expect(Number(lead4Row.assigned_manager_id)).toBe(Number(mgr2.id));
    const inactiveCheck = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads WHERE assigned_manager_id = $1', [mgrInactive.id]);
    expect(inactiveCheck.rows[0].cnt).toBe(0);

    // Verify GET /sandbox-leads enforces project isolation & masks raw PII
    const p3Leads = await request(app).get('/api/marketing/lead-ads/sandbox-leads').set('x-test-role', 'P3_MANAGER');
    expect(p3Leads.status).toBe(200);
    expect(p3Leads.body.data.every(l => Number(l.project_id) === 3)).toBe(true);
    expect(JSON.stringify(p3Leads.body)).not.toContain('+992927001111');
    expect(JSON.stringify(logs)).not.toContain('+992927001111');
    expect(JSON.stringify(logs)).not.toContain(TEST_SECRET);

    // Verify Asia/Dushanbe SLA working hours (UTC+5, 09:00-18:00)
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T05:00:00.000Z', 15)).toBe('2026-12-14T05:15:00.000Z'); // 10:00 -> 10:15
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T02:30:00.000Z', 15)).toBe('2026-12-14T04:15:00.000Z'); // 07:30 -> 09:15
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T14:00:00.000Z', 15)).toBe('2026-12-15T04:15:00.000Z'); // 19:00 -> next day 09:15

    await pg.close();
  });

  it('4. enforces feature flags OFF by default, rate limiting, RBAC & parallel duplicate intake protection', async () => {
    const pg = await initSandboxDb();
    const provider = new MockMetaLeadAdsProvider();

    // Feature flags OFF -> 503 fail-closed
    const disabledCfg = makeConfig({
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'false',
      MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'false',
    });
    const { app: disabledApp } = mountTestApp({ pg, cfg: disabledCfg, provider, triggerMinIntervalMs: 0 });
    const wOff = await request(disabledApp).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(wOff.status).toBe(503);
    expect(wOff.body.error.code).toBe('MARKETING_LEAD_ADS_WORKER_DISABLED');

    const rOff = await request(disabledApp)
      .post('/api/marketing/lead-ads/recovery/sync')
      .set('x-test-role', 'ADMIN')
      .send({ metaPageId: 'page_tozon_plaza_001', formId: 'form_plaza_0pct_001' });
    expect(rOff.status).toBe(503);
    expect(rOff.body.error.code).toBe('MARKETING_LEAD_ADS_RECOVERY_DISABLED');

    // Unauthorized role -> 403
    const cashierBlocked = await request(disabledApp).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'CASHIER');
    expect(cashierBlocked.status).toBe(403);

    // Rate limiting on /worker/run-once
    const { app: rateLimitedApp, sandboxIntakeService } = mountTestApp({
      pg,
      cfg: makeConfig(),
      provider,
      triggerMinIntervalMs: 5000,
    });
    const first = await request(rateLimitedApp).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(first.status).toBe(200);
    const secondImmediate = await request(rateLimitedApp).post('/api/marketing/lead-ads/worker/run-once').set('x-test-role', 'ADMIN');
    expect(secondImmediate.status).toBe(429);
    expect(secondImmediate.body.error.code).toBe('MARKETING_WORKER_RATE_LIMITED');

    // Parallel business dedup race protection (2 simultaneous intakes for same phone & project -> 1 contact, 1 active lead)
    const normalizedSame = {
      status: 'READY',
      reviewReasons: [],
      contact: { fullName: 'Parallel Client', phoneE164: '+992927009999', email: null, preferredLanguage: 'ru' },
      intent: { rooms: '3', budget: null, paymentMethod: null, downPayment: null, paymentTerm: null, extraAnswers: {} },
    };
    await Promise.all([
      sandboxIntakeService.dryRunOrIntake({ projectId: 3, externalLeadId: 'race_ext_1', sourceCode: 'FACEBOOK_LEAD_ADS', normalizedLead: normalizedSame }),
      sandboxIntakeService.dryRunOrIntake({ projectId: 3, externalLeadId: 'race_ext_2', sourceCode: 'FACEBOOK_LEAD_ADS', normalizedLead: normalizedSame }),
    ]);

    const cCnt = await pg.query(`SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_contacts WHERE phone_e164 = '+992927009999'`);
    const lCnt = await pg.query(`SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads WHERE project_id = 3`);
    expect(cCnt.rows[0].cnt).toBe(1);
    expect(lCnt.rows[0].cnt).toBe(1);

    await pg.close();
  });
});
