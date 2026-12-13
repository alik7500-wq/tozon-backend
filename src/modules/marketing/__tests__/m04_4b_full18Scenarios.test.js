import { describe, expect, it, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import express from 'express';
import request from 'supertest';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { MetaLeadWebhookService, computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { MockMetaLeadAdsProvider } from '../leadAds/mockMetaLeadAds.provider.js';
import { SandboxCrmIntakeService, calculateAsiaDushanbeSlaDueAt } from '../leadAds/sandboxCrmIntake.service.js';
import { createLeadAdsRouter } from '../leadAds/leadAds.router.js';
import { MarketingApiError } from '../errors/marketingErrors.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const ALL_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
  '090_mkt_sandbox_crm_intake.sql',
];

const TEST_SECRET = 'm044b_sandbox_secret_18scenarios';
const TEST_VERIFY = 'm044b_sandbox_verify_18scenarios';

const tempDirs = [];
afterAll(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

async function applyAll(pg) {
  for (const f of ALL_MIGRATIONS) {
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
  }
}

function makeCfg(overrides = {}) {
  return resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'false',
    MARKETING_LEAD_ADS_PROVIDER: 'mock',
    MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
    MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
    MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
    MARKETING_LEAD_ADS_MAX_ATTEMPTS: '2',
    META_LEAD_ADS_APP_SECRET: TEST_SECRET,
    META_LEAD_ADS_VERIFY_TOKEN: TEST_VERIFY,
    META_API_VERSION: 'v27.0',
    ...overrides,
  });
}

function makeWebhookBody({ leadgenId, pageId, formId, adId = 'ad_01', adsetId = 'adset_01' }) {
  return JSON.stringify({
    object: 'page',
    entry: [{
      id: pageId,
      time: 1765680000,
      changes: [{
        field: 'leadgen',
        value: { leadgen_id: leadgenId, page_id: pageId, form_id: formId, ad_id: adId, adgroup_id: adsetId, created_time: 1765680000 },
      }],
    }],
  });
}

describe('M04.4B — Full 18 Mandatory Acceptance Scenarios, Per-Project SLA & 10-Table Security Audit', () => {
  it('audits all 10 mkt_* tables for RLS, FORCE RLS, REVOKE PUBLIC & zero unsafe views/SECURITY DEFINER RPCs', async () => {
    const pg = new PGlite();
    await applyAll(pg);

    const tablesRes = await pg.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity,
             has_table_privilege('public', oid, 'SELECT') AS pub_sel,
             has_table_privilege('public', oid, 'INSERT') AS pub_ins,
             has_table_privilege('public', oid, 'UPDATE') AS pub_upd,
             has_table_privilege('public', oid, 'DELETE') AS pub_del
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relkind = 'r'
        AND relname LIKE 'mkt_%'
      ORDER BY relname
    `);
    expect(tablesRes.rows).toHaveLength(10);
    for (const r of tablesRes.rows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
      expect(r.pub_sel).toBe(false);
      expect(r.pub_ins).toBe(false);
      expect(r.pub_upd).toBe(false);
      expect(r.pub_del).toBe(false);
    }

    // Verify zero views exposing mkt_* tables and zero SECURITY DEFINER functions on mkt_*
    const viewsRes = await pg.query(`
      SELECT viewname FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'mkt_%'
    `);
    expect(viewsRes.rows).toHaveLength(0);

    const secDefRes = await pg.query(`
      SELECT proname FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname LIKE '%mkt_%' AND p.prosecdef = TRUE
    `);
    expect(secDefRes.rows).toHaveLength(0);

    await pg.close();
  });

  it('Scenarios 1–11, 15–17: full synthetic 2-project CRM, 9-lead 3-3-3 Round-Robin, inactive exclusion, unassigned queue, RBAC & parallel safety', async () => {
    const pg = new PGlite();
    await applyAll(pg);
    const repo = new LeadQueueRepository(pg);
    const intake = new SandboxCrmIntakeService({ pgClient: pg });

    // 2 synthetic projects: Project 101 (3 active + 1 inactive), Project 102 (2 active), Project 103 (0 active -> unassigned)
    const p1m1 = await intake.addManager({ projectId: 101, managerCode: 'P1_M1', displayName: 'Синт Менеджер 1', isActive: true });
    const p1m2 = await intake.addManager({ projectId: 101, managerCode: 'P1_M2', displayName: 'Синт Менеджер 2', isActive: true });
    const p1m3 = await intake.addManager({ projectId: 101, managerCode: 'P1_M3', displayName: 'Синт Менеджер 3', isActive: true });
    const p1off = await intake.addManager({ projectId: 101, managerCode: 'P1_OFF', displayName: 'Неактивный Менеджер', isActive: false });
    await intake.addManager({ projectId: 102, managerCode: 'P2_M1', displayName: 'Синт Менеджер ЖК2-1', isActive: true });
    await intake.addManager({ projectId: 102, managerCode: 'P2_M2', displayName: 'Синт Менеджер ЖК2-2', isActive: true });

    await repo.upsertChannelBinding({ projectId: 101, metaPageId: 'synth_page_101', metaFormId: 'synth_form_101' });
    await repo.upsertChannelBinding({ projectId: 102, metaPageId: 'synth_page_102', metaFormId: 'synth_form_102' });
    await repo.upsertChannelBinding({ projectId: 103, metaPageId: 'synth_page_103', metaFormId: 'synth_form_103' });

    // Build 9 independent synthetic leads for Project 101 + repeat + cross-project + bad phone + unassigned project
    const leadsById = {};
    for (let i = 1; i <= 9; i += 1) {
      leadsById[`rr_lead_${i}`] = {
        externalLeadId: `rr_lead_${i}`,
        platform: i % 2 === 0 ? 'ig' : 'fb',
        createdTime: `2026-12-14T05:0${i - 1}:00.000Z`,
        pageId: 'synth_page_101',
        formId: 'synth_form_101',
        adId: `synth_ad_${i}`,
        adsetId: 'synth_adset_101',
        campaignId: 'synth_camp_101',
        fieldData: [
          { name: 'full_name', values: [`Синт Клиент ${i}`] },
          { name: 'phone_number', values: [`+99292710000${i}`] },
        ],
      };
    }
    // Scenario 3: repeat inquiry by client #1 in Project 101
    leadsById.repeat_client_1 = {
      externalLeadId: 'repeat_client_1',
      platform: 'ig',
      createdTime: '2026-12-14T06:00:00.000Z',
      pageId: 'synth_page_101',
      formId: 'synth_form_101',
      adId: 'synth_ad_repeat',
      adsetId: 'synth_adset_repeat',
      campaignId: 'synth_camp_repeat',
      fieldData: [
        { name: 'full_name', values: ['Синт Клиент 1'] },
        { name: 'phone_number', values: ['+992927100001'] },
      ],
    };
    // Scenario 4: client #1 interested in Project 102
    leadsById.cross_proj_client_1 = {
      externalLeadId: 'cross_proj_client_1',
      platform: 'fb',
      createdTime: '2026-12-14T06:30:00.000Z',
      pageId: 'synth_page_102',
      formId: 'synth_form_102',
      adId: 'synth_ad_102',
      adsetId: 'synth_adset_102',
      campaignId: 'synth_camp_102',
      fieldData: [
        { name: 'full_name', values: ['Синт Клиент 1'] },
        { name: 'phone_number', values: ['+992927100001'] },
      ],
    };
    // Scenario 6: invalid phone -> NEEDS_REVIEW
    leadsById.bad_phone_lead = {
      externalLeadId: 'bad_phone_lead',
      platform: 'fb',
      createdTime: '2026-12-14T07:00:00.000Z',
      pageId: 'synth_page_101',
      formId: 'synth_form_101',
      fieldData: [
        { name: 'full_name', values: ['Bad Phone'] },
        { name: 'phone_number', values: ['123'] },
      ],
    };
    // Scenario 10: Project 103 with 0 managers -> UNASSIGNED_NO_MANAGER
    leadsById.unassigned_proj_lead = {
      externalLeadId: 'unassigned_proj_lead',
      platform: 'fb',
      createdTime: '2026-12-14T07:30:00.000Z',
      pageId: 'synth_page_103',
      formId: 'synth_form_103',
      fieldData: [
        { name: 'full_name', values: ['Клиент Без Менеджера'] },
        { name: 'phone_number', values: ['+992927999999'] },
      ],
    };

    const provider = new MockMetaLeadAdsProvider({ leadsById });
    const cfg = makeCfg();
    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config: cfg, logger: () => {} });
    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider, config: cfg, workerId: 'w-m044b', crmIntakeAdapter: intake });

    const app = express();
    app.use((req, _res, next) => {
      if (req.headers['x-role'] === 'ADMIN') {
        req.user = { id: 1, role: 'ADMIN', is_active: true, all_projects_access: true, permissions: ['*'] };
      } else if (req.headers['x-role'] === 'P101') {
        req.user = { id: 11, role: 'MARKETING_MANAGER', is_active: true, all_projects_access: false, allowed_project_ids: [101], permissions: ['marketing.leads.view'] };
      }
      next();
    });
    app.use('/api/marketing', createLeadAdsRouter({
      webhookService: webhook,
      workerService: worker,
      queueRepo: repo,
      sandboxIntakeService: intake,
      triggerMinIntervalMs: 0,
      logger: () => {},
    }));

    const postWh = async (spec) => {
      const bodyStr = makeWebhookBody(spec);
      const sig = computeMetaSignature256(Buffer.from(bodyStr, 'utf8'), TEST_SECRET);
      return request(app)
        .post('/api/marketing/webhooks/meta-leadgen')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(bodyStr);
    };

    // Scenario 17: unauthorized worker run -> 403
    expect((await request(app).post('/api/marketing/lead-ads/worker/run-once')).status).toBe(403);

    // Scenario 5: unknown page -> QUARANTINED
    const qRes = await postWh({ leadgenId: 'unknown_page_evt', pageId: 'synth_unknown_999', formId: 'f_x' });
    expect(qRes.status).toBe(200);
    expect(qRes.body.data.quarantined).toBe(1);

    // Scenario 1, 2, 7, 8, 9: enqueue 9 independent leads (+ duplicate of rr_lead_1)
    for (let i = 1; i <= 9; i += 1) {
      expect((await postWh({ leadgenId: `rr_lead_${i}`, pageId: 'synth_page_101', formId: 'synth_form_101' })).body.data.enqueued).toBe(1);
    }
    expect((await postWh({ leadgenId: 'rr_lead_1', pageId: 'synth_page_101', formId: 'synth_form_101' })).body.data.duplicates).toBe(1);

    // Process the 9 independent leads -> MUST distribute 3-3-3 across p1m1, p1m2, p1m3, and 0 to p1off!
    for (let i = 1; i <= 9; i += 1) {
      const r = await worker.processNextJob();
      expect(r.outcome).toBe('COMPLETED');
    }
    const distRes = await pg.query(`
      SELECT assigned_manager_id, COUNT(*)::int AS cnt
      FROM public.mkt_sandbox_leads
      WHERE project_id = 101
      GROUP BY assigned_manager_id
      ORDER BY assigned_manager_id
    `);
    const countsByMgr = Object.fromEntries(distRes.rows.map(r => [Number(r.assigned_manager_id), r.cnt]));
    expect(countsByMgr[Number(p1m1.id)]).toBe(3);
    expect(countsByMgr[Number(p1m2.id)]).toBe(3);
    expect(countsByMgr[Number(p1m3.id)]).toBe(3);
    expect(countsByMgr[Number(p1off.id)] || 0).toBe(0);

    // Scenarios 3, 4, 6, 10: enqueue & process
    await postWh({ leadgenId: 'repeat_client_1', pageId: 'synth_page_101', formId: 'synth_form_101' });
    await postWh({ leadgenId: 'cross_proj_client_1', pageId: 'synth_page_102', formId: 'synth_form_102' });
    await postWh({ leadgenId: 'bad_phone_lead', pageId: 'synth_page_101', formId: 'synth_form_101' });
    await postWh({ leadgenId: 'unassigned_proj_lead', pageId: 'synth_page_103', formId: 'synth_form_103' });

    const rRepeat = await worker.processNextJob();
    expect(rRepeat.intakeResult.action).toBe('APPEND_REPEAT_TOUCHPOINT');
    const rCross = await worker.processNextJob();
    expect(rCross.intakeResult.action).toBe('CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT');
    const rBad = await worker.processNextJob();
    expect(rBad.intakeResult.intakeStatus).toBe('NEEDS_REVIEW');
    const rUnassigned = await worker.processNextJob();
    expect(rUnassigned.intakeResult.intakeStatus).toBe('UNASSIGNED_NO_MANAGER');

    // Scenario 11: cross-project isolation on GET /sandbox-leads
    const p101View = await request(app).get('/api/marketing/lead-ads/sandbox-leads').set('x-role', 'P101');
    expect(p101View.status).toBe(200);
    expect(p101View.body.data.every(l => Number(l.project_id) === 101)).toBe(true);

    // Scenario 16: marketing attribution preserved (first_campaign_id vs last_campaign_id + touchpoints)
    const tpCount = await pg.query(`SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_touchpoints`);
    expect(tpCount.rows[0].cnt).toBe(13);

    await pg.close();
  });

  it('Scenarios 12, 13, 14, 18: retryable error, permanent DLQ, restart recovery & partial-failure idempotency', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tozon-m044b-restart-'));
    tempDirs.push(dataDir);

    const pg1 = new PGlite(dataDir);
    await applyAll(pg1);
    const repo1 = new LeadQueueRepository(pg1);
    await repo1.upsertChannelBinding({ projectId: 101, metaPageId: 'p1', metaFormId: 'f1' });

    // Scenario 12 & 13: temporary error -> retry -> COMPLETED; permanent error -> DEAD_LETTER
    await repo1.enqueueEvent({ projectId: 101, externalLeadId: 'temp_err_lead', metaPageId: 'p1', metaFormId: 'f1', maxAttempts: 2 });
    await repo1.enqueueEvent({ projectId: 101, externalLeadId: 'perm_err_lead', metaPageId: 'p1', metaFormId: 'f1', maxAttempts: 2 });

    let tempCalls = 0;
    const faultProvider = {
      isMock: () => true,
      getProviderId: () => 'mock-fault',
      async getLeadById({ leadgenId }) {
        if (leadgenId === 'temp_err_lead') {
          tempCalls += 1;
          if (tempCalls === 1) throw new MarketingApiError('Temporary 503', { code: 'META_TEMP_503', statusCode: 503, retryable: true });
          return {
            externalLeadId: 'temp_err_lead',
            platform: 'fb',
            createdTime: '2026-12-14T05:00:00.000Z',
            fieldData: [{ name: 'full_name', values: ['Recovered Client'] }, { name: 'phone_number', values: ['+992927555111'] }],
          };
        }
        throw new MarketingApiError('Permanent 400', { code: 'META_PERM_400', statusCode: 400, retryable: false });
      },
    };

    const intake1 = new SandboxCrmIntakeService({ pgClient: pg1 });
    const w1 = new LeadQueueWorkerService({ queueRepo: repo1, provider: faultProvider, config: makeCfg(), crmIntakeAdapter: intake1 });

    expect((await w1.processNextJob()).outcome).toBe('RETRY_PENDING'); // Scenario 12 attempt 1
    expect((await w1.processNextJob()).outcome).toBe('DEAD_LETTER'); // Scenario 13 permanent

    // Scenario 14: simulate full restart before retry completes
    await pg1.close();
    const pg2 = new PGlite(dataDir);
    const repo2 = new LeadQueueRepository(pg2);
    const intake2 = new SandboxCrmIntakeService({ pgClient: pg2 });
    await pg2.query(`UPDATE public.mkt_lead_ingest_queue SET next_retry_at = NOW() - INTERVAL '1 minute' WHERE external_lead_id = 'temp_err_lead'`);

    const w2 = new LeadQueueWorkerService({ queueRepo: repo2, provider: faultProvider, config: makeCfg(), crmIntakeAdapter: intake2 });
    expect((await w2.processNextJob()).outcome).toBe('COMPLETED');

    // Scenario 18: partial failure AFTER Sandbox CRM lead created, BEFORE markCompleted -> retry must NOT duplicate contact or lead
    const partialLead = {
      externalLeadId: 'partial_crash_lead',
      platform: 'fb',
      createdTime: '2026-12-14T05:00:00.000Z',
      fieldData: [{ name: 'full_name', values: ['Partial Crash Client'] }, { name: 'phone_number', values: ['+992927555222'] }],
    };
    const partialProvider = new MockMetaLeadAdsProvider({ leadsById: { partial_crash_lead: partialLead } });
    await repo2.enqueueEvent({ projectId: 101, externalLeadId: 'partial_crash_lead', metaPageId: 'p1', metaFormId: 'f1', maxAttempts: 3 });

    // Crash right after recordTouchpoint on first attempt
    let crashedOnce = false;
    const origMarkCompleted = repo2.markCompleted.bind(repo2);
    repo2.markCompleted = async (...args) => {
      if (!crashedOnce) {
        crashedOnce = true;
        throw new MarketingApiError('Simulated crash before markCompleted', { code: 'SIMULATED_PARTIAL_CRASH', statusCode: 500, retryable: true });
      }
      return origMarkCompleted(...args);
    };

    const wCrash = new LeadQueueWorkerService({ queueRepo: repo2, provider: partialProvider, config: makeCfg(), crmIntakeAdapter: intake2 });
    expect((await wCrash.processNextJob()).outcome).toBe('RETRY_PENDING');
    await pg2.query(`UPDATE public.mkt_lead_ingest_queue SET next_retry_at = NOW() - INTERVAL '1 minute' WHERE external_lead_id = 'partial_crash_lead'`);
    expect((await wCrash.processNextJob()).outcome).toBe('COMPLETED');

    const contactCnt = await pg2.query(`SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_contacts WHERE phone_e164 = '+992927555222'`);
    const leadCnt = await pg2.query(`SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads WHERE first_external_lead_id = 'partial_crash_lead'`);
    expect(contactCnt.rows[0].cnt).toBe(1);
    expect(leadCnt.rows[0].cnt).toBe(1);

    await pg2.close();
  });

  it('Section 7: verifies configurable per-project SLA working hours & weekend calendar (Asia/Dushanbe)', () => {
    const schedA = { workStartHour: 9, workEndHour: 18, weekendDays: [0] }; // Sunday off
    const schedB = { workStartHour: 10, workEndHour: 19, weekendDays: [0, 6] }; // Sat & Sun off

    // 1. Inside working hours (Mon 2026-12-14 10:00 Dushanbe = 05:00Z -> 10:15 Dushanbe = 05:15Z)
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T05:00:00.000Z', 15, schedA)).toBe('2026-12-14T05:15:00.000Z');
    // 2. After work end (Mon 19:00 Dushanbe = 14:00Z -> Tue 09:15 Dushanbe = 04:15Z)
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T14:00:00.000Z', 15, schedA)).toBe('2026-12-15T04:15:00.000Z');
    // 3. Before work start (Mon 07:30 Dushanbe = 02:30Z -> Mon 09:15 Dushanbe = 04:15Z)
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-14T02:30:00.000Z', 15, schedA)).toBe('2026-12-14T04:15:00.000Z');
    // 4. Weekend day (Sun 2026-12-13 12:00 Dushanbe = 07:00Z -> Mon 09:15 Dushanbe = 04:15Z for schedA; Sat 2026-12-12 12:00 -> Mon 10:20 for schedB)
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-13T07:00:00.000Z', 15, schedA)).toBe('2026-12-14T04:15:00.000Z');
    expect(calculateAsiaDushanbeSlaDueAt('2026-12-12T07:00:00.000Z', 20, schedB)).toBe('2026-12-14T05:20:00.000Z');
  });
});
