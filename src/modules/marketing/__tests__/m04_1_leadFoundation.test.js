import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  assertLiveLeadAdsAllowed,
  resolveLeadAdsConfig,
  scrubSecretsAndPii,
} from '../leadAds/leadAds.config.js';
import { MockMetaLeadAdsProvider } from '../leadAds/mockMetaLeadAds.provider.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import {
  MetaLeadWebhookService,
  computeMetaSignature256,
} from '../leadAds/leadWebhook.service.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import {
  createDryRunCrmIntakeAdapter,
  evaluateBusinessDeduplication,
  normalizePhoneE164,
} from '../leadAds/crmReuse.adapters.js';
import {
  MARKETING_PERMISSIONS,
  hasLeadAdsPermission,
} from '../rbac/marketingAccess.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const readSql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8');

async function createIsolatedPgliteWithM04() {
  const db = new PGlite();
  // Create anon & authenticated roles to test explicit REVOKE ALL (M04.1 §13 #4)
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
    END $$;
  `);
  await db.exec(readSql('085_mkt_lead_channel_bindings.sql'));
  await db.exec(readSql('086_mkt_lead_ingest_queue.sql'));
  await db.exec(readSql('087_mkt_lead_touchpoints.sql'));
  await db.exec(readSql('088_mkt_deal_attributions.sql'));
  return db;
}

const TEST_SECRET = 'test_meta_app_secret_do_not_log_123456';
const TEST_VERIFY_TOKEN = 'test_verify_token_tozon_plaza_987654';

function makeEnabledTestConfig(overrides = {}) {
  return resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'mock',
    MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
    MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
    META_LEAD_ADS_APP_SECRET: TEST_SECRET,
    META_LEAD_ADS_VERIFY_TOKEN: TEST_VERIFY_TOKEN,
    MARKETING_LEAD_ADS_MAX_ATTEMPTS: '3',
    MARKETING_LEAD_ADS_LEASE_SECONDS: '30',
    ...overrides,
  });
}

function makeLeadgenWebhookPayload({
  pageId = 'page_tozon_plaza_001',
  formId = 'form_plaza_0pct_001',
  leadgenId = 'leadgen_synth_fb_001',
  adId = 'ad_plaza_36m_001',
  adgroupId = 'adset_plaza_khujand_001',
  extraProjectId = undefined,
} = {}) {
  const value = {
    leadgen_id: leadgenId,
    page_id: pageId,
    form_id: formId,
    ad_id: adId,
    adgroup_id: adgroupId,
    created_time: 1765447200,
  };
  if (extraProjectId !== undefined) value.project_id = extraProjectId;
  return {
    object: 'page',
    entry: [{ id: pageId, time: 1765447200, changes: [{ field: 'leadgen', value }] }],
  };
}

describe('M04.1 — Lead Integration Foundation (All 26 Mandatory Checks in Isolated PGlite)', () => {
  it('#1-#5 verifies migrations 085-088, idempotent re-run, rollback, RLS/GRANT, immutability, multi-project isolation & POPUTKI exclusion', async () => {
    const db = await createIsolatedPgliteWithM04();

    // #2 Idempotent re-application
    await db.exec(readSql('085_mkt_lead_channel_bindings.sql'));
    await db.exec(readSql('086_mkt_lead_ingest_queue.sql'));
    await db.exec(readSql('087_mkt_lead_touchpoints.sql'));
    await db.exec(readSql('088_mkt_deal_attributions.sql'));

    // #4 RLS enabled + anon/authenticated privileges revoked
    for (const tbl of [
      'mkt_lead_channel_bindings',
      'mkt_lead_ingest_queue',
      'mkt_lead_touchpoints',
      'mkt_deal_attributions',
    ]) {
      const rls = await db.query(
        `SELECT relrowsecurity FROM pg_class WHERE relname = $1`,
        [tbl],
      );
      expect(rls.rows[0].relrowsecurity, `RLS must be enabled on ${tbl}`).toBe(true);
      const priv = await db.query(
        `SELECT has_table_privilege('anon', $1, 'SELECT') AS anon_sel,
                has_table_privilege('authenticated', $1, 'SELECT') AS auth_sel`,
        [`public.${tbl}`],
      );
      expect(priv.rows[0].anon_sel).toBe(false);
      expect(priv.rows[0].auth_sel).toBe(false);
    }

    // #5 Multi-project bindings (TOZON PLAZA=3, TOWER=4, GARDEN=5, RESIDENCE=6, Кристалл=7)
    await db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, meta_ad_account_id, meta_form_id)
       VALUES
         (3, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'act_1487124836940471', 'form_plaza_0pct_001'),
         (3, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'act_1487124836940471', 'form_plaza_11plans_002'),
         (4, 'META_LEAD_ADS', 'page_tozon_tower_002', 'act_tower_002', NULL),
         (5, 'META_LEAD_ADS', 'page_tozon_garden_003', 'act_garden_003', NULL)`,
    );

    // POPUTKI.ONLINE strictly excluded by CHECK constraint
    await expect(db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, auth_config_ref)
       VALUES (99, 'META_LEAD_ADS', 'page_poputki', 'poputki_online_token')`,
    )).rejects.toThrow();

    // Ambiguous duplicate active page+form rejected by UNIQUE index
    await expect(db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, meta_form_id)
       VALUES (4, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'form_plaza_0pct_001')`,
    )).rejects.toThrow();

    // Immutable touchpoints trigger + cross-project origin check on mkt_deal_attributions
    const tp = await db.query(
      `INSERT INTO public.mkt_lead_touchpoints (project_id, external_source, external_lead_id, source_code, campaign_id, is_first_touch)
       VALUES (3, 'META_LEAD_ADS', 'lg_immut_1', 'FACEBOOK_LEAD_ADS', 'camp_1', TRUE)
       RETURNING id`,
    );
    await expect(db.query(
      `UPDATE public.mkt_lead_touchpoints SET campaign_id = 'camp_hacked' WHERE id = $1`,
      [tp.rows[0].id],
    )).rejects.toThrow(/immutable/);

    // Cross-project origin mismatch rejected by trigger
    await expect(db.query(
      `INSERT INTO public.mkt_deal_attributions (project_id, origin_project_id, deal_id, attribution_model, touchpoint_id, source_code)
       VALUES (4, 99, 1001, 'FIRST_TOUCH', $1, 'FACEBOOK_LEAD_ADS')`,
      [tp.rows[0].id],
    )).rejects.toThrow(/Cross-project integrity violation/);

    // Valid attribution + zero double-counting UNIQUE (deal_id, attribution_model)
    await db.query(
      `INSERT INTO public.mkt_deal_attributions (project_id, origin_project_id, deal_id, attribution_model, touchpoint_id, source_code)
       VALUES (3, 3, 1001, 'FIRST_TOUCH', $1, 'FACEBOOK_LEAD_ADS')`,
      [tp.rows[0].id],
    );
    await expect(db.query(
      `INSERT INTO public.mkt_deal_attributions (project_id, origin_project_id, deal_id, attribution_model, touchpoint_id, source_code)
       VALUES (3, 3, 1001, 'FIRST_TOUCH', $1, 'FACEBOOK_LEAD_ADS')`,
      [tp.rows[0].id],
    )).rejects.toThrow();

    // #3 Symmetric rollback preserves unrelated tables
    await db.exec(`CREATE TABLE public.unrelated_crm_sentinel (id INT PRIMARY KEY); INSERT INTO public.unrelated_crm_sentinel VALUES (42);`);
    await db.exec(readSql('rollback_088_mkt_deal_attributions.sql'));
    await db.exec(readSql('rollback_087_mkt_lead_touchpoints.sql'));
    await db.exec(readSql('rollback_086_mkt_lead_ingest_queue.sql'));
    await db.exec(readSql('rollback_085_mkt_lead_channel_bindings.sql'));
    const sentinel = await db.query(`SELECT id FROM public.unrelated_crm_sentinel`);
    expect(sentinel.rows[0].id).toBe(42);
    await db.close();
  });

  it('#6-#13 verifies Webhook GET challenge, HMAC-SHA256 signatures, unknown page quarantine, external project_id rejection, duplicate & parallel delivery', async () => {
    const db = await createIsolatedPgliteWithM04();
    await db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, meta_ad_account_id, meta_form_id)
       VALUES (3, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'act_1487124836940471', 'form_plaza_0pct_001')`,
    );

    const repo = new LeadQueueRepository(db);
    const config = makeEnabledTestConfig();
    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config });

    // #9 Valid GET verification challenge
    expect(webhook.verifyChallenge({
      mode: 'subscribe',
      verifyToken: TEST_VERIFY_TOKEN,
      challenge: 'challenge_12345',
    })).toBe('challenge_12345');

    // #10 Invalid verify token -> 403
    expect(() => webhook.verifyChallenge({
      mode: 'subscribe',
      verifyToken: 'wrong_token',
      challenge: 'challenge_12345',
    })).toThrow(/Неверный verify token/);

    const payload = makeLeadgenWebhookPayload({ extraProjectId: 999 });
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const validSig = computeMetaSignature256(raw, TEST_SECRET);

    // #8 Missing signature -> 401
    await expect(webhook.receiveWebhook({ rawBody: raw, signatureHeader: null, payload }))
      .rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_MISSING', statusCode: 401 });

    // #7 Invalid signature -> 403
    await expect(webhook.receiveWebhook({ rawBody: raw, signatureHeader: `sha256=${'0'.repeat(64)}`, payload }))
      .rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID', statusCode: 403 });

    // #6 Valid signature -> enqueued with binding's projectId=3 (NOT untrusted external project_id=999!)
    const ok = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: validSig, payload });
    expect(ok.enqueued).toBe(1);
    expect(ok.events[0].projectId).toBe(3);

    // #12 Duplicate leadgen_id -> deduplicated at DB level
    const dup = await webhook.receiveWebhook({ rawBody: raw, signatureHeader: validSig, payload });
    expect(dup.duplicates).toBe(1);
    expect(dup.enqueued).toBe(0);

    // #13 Parallel delivery of identical event -> strictly 1 DB row
    const parallelPayload = makeLeadgenWebhookPayload({ leadgenId: 'leadgen_synth_ig_002' });
    const parallelRaw = Buffer.from(JSON.stringify(parallelPayload), 'utf8');
    const parallelSig = computeMetaSignature256(parallelRaw, TEST_SECRET);
    const [p1, p2] = await Promise.all([
      webhook.receiveWebhook({ rawBody: parallelRaw, signatureHeader: parallelSig, payload: parallelPayload }),
      webhook.receiveWebhook({ rawBody: parallelRaw, signatureHeader: parallelSig, payload: parallelPayload }),
    ]);
    expect(p1.enqueued + p2.enqueued).toBe(1);
    expect(p1.duplicates + p2.duplicates).toBe(1);

    // #11 Unknown page -> QUARANTINED (never dropped, never routed to wrong project)
    const unknownPayload = makeLeadgenWebhookPayload({
      pageId: 'page_unknown_999',
      leadgenId: 'leadgen_unknown_page_001',
    });
    const unknownRaw = Buffer.from(JSON.stringify(unknownPayload), 'utf8');
    const unknownSig = computeMetaSignature256(unknownRaw, TEST_SECRET);
    const qRes = await webhook.receiveWebhook({ rawBody: unknownRaw, signatureHeader: unknownSig, payload: unknownPayload });
    expect(qRes.quarantined).toBe(1);
    expect(qRes.events[0].status).toBe('QUARANTINED');

    await db.close();
  });

  it('#14-#26 verifies parallel workers, stale lease recovery, auth/rate-limit/timeout/DLQ, manual replay, PII/secret masking, feature flags, RBAC & CRM dedup contract', async () => {
    const db = await createIsolatedPgliteWithM04();
    await db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, meta_ad_account_id, meta_form_id)
       VALUES (3, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'act_1487124836940471', 'form_plaza_0pct_001')`,
    );

    const repo = new LeadQueueRepository(db);
    const config = makeEnabledTestConfig({ MARKETING_LEAD_ADS_MAX_ATTEMPTS: '2' });
    const webhook = new MetaLeadWebhookService({ queueRepo: repo, config });
    const provider = new MockMetaLeadAdsProvider();
    const dryRunCrm = createDryRunCrmIntakeAdapter();

    // Enqueue 2 normal leads (FB + IG with fallback ad metadata enrichment)
    for (const lgId of ['leadgen_synth_fb_001', 'leadgen_synth_ig_002']) {
      const p = makeLeadgenWebhookPayload({ leadgenId: lgId, adId: lgId.includes('ig') ? 'ad_plaza_40m_002' : 'ad_plaza_36m_001' });
      const raw = Buffer.from(JSON.stringify(p), 'utf8');
      await webhook.receiveWebhook({ rawBody: raw, signatureHeader: computeMetaSignature256(raw, TEST_SECRET), payload: p });
    }

    // #14 Parallel workers claiming jobs -> each job claimed & completed strictly once
    const w1 = new LeadQueueWorkerService({ queueRepo: repo, provider, config, workerId: 'worker-A', crmIntakeAdapter: dryRunCrm });
    const w2 = new LeadQueueWorkerService({ queueRepo: repo, provider, config, workerId: 'worker-B', crmIntakeAdapter: dryRunCrm });
    const [r1, r2] = await Promise.all([w1.processNextJob(), w2.processNextJob()]);
    expect(r1.outcome).toBe('COMPLETED');
    expect(r2.outcome).toBe('COMPLETED');
    expect(r1.job.id).not.toBe(r2.job.id);
    // IG lead enriched missing campaign_id/adset_id via getAdMetadata
    const tps = await db.query(`SELECT external_lead_id, source_code, campaign_id, masked_contact_preview FROM public.mkt_lead_touchpoints ORDER BY external_lead_id`);
    expect(tps.rows).toHaveLength(2);
    expect(tps.rows[1].source_code).toBe('INSTAGRAM_LEAD_ADS');
    expect(tps.rows[1].campaign_id).toBe('camp_plaza_leads_001');
    // #22 PII masked in touchpoints (no raw phone/email/name)
    expect(tps.rows[0].masked_contact_preview).not.toContain('+992927000101');
    expect(tps.rows[0].masked_contact_preview).not.toContain('synth.buyer.a@example.test');
    expect(tps.rows[0].masked_contact_preview).toContain('***');

    // #15 Completed jobs are never re-claimed
    expect(await w1.processNextJob()).toBeNull();

    // #16 Stale lease recovery
    const stuckEnq = await repo.enqueueEvent({
      projectId: 3,
      externalLeadId: 'leadgen_stuck_001',
      metaPageId: 'page_tozon_plaza_001',
      metaFormId: 'form_plaza_0pct_001',
    });
    await db.query(
      `UPDATE public.mkt_lead_ingest_queue SET status = 'PROCESSING', attempts = 1, locked_by = 'dead-worker', lease_expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
      [stuckEnq.event.id],
    );
    const recovered = await w1.recoverStuckJobs();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe('RETRY_PENDING');
    await db.query(`DELETE FROM public.mkt_lead_ingest_queue WHERE id = $1`, [stuckEnq.event.id]);

    // #17 Auth error (non-retryable) -> immediate DEAD_LETTER (#20)
    provider.addSyntheticLead({ externalLeadId: 'leadgen_auth_fail', platform: 'fb', pageId: 'page_tozon_plaza_001', fieldData: [] });
    provider.setFault('leadgen_auth_fail', 'AUTH_ERROR');
    const authEnq = await repo.enqueueEvent({ projectId: 3, externalLeadId: 'leadgen_auth_fail', metaPageId: 'page_tozon_plaza_001', maxAttempts: 3 });
    const authRes = await w1.processNextJob();
    expect(authRes.outcome).toBe('DEAD_LETTER');
    expect(authRes.errorCode).toBe('META_LEAD_ADS_AUTH_ERROR');

    // #18 Rate limit -> RETRY_PENDING with backoff
    provider.addSyntheticLead({ externalLeadId: 'leadgen_rl_001', platform: 'fb', pageId: 'page_tozon_plaza_001', fieldData: [] });
    provider.setFault('leadgen_rl_001', { type: 'RATE_LIMIT', retryAfterSeconds: 45, remaining: 1 });
    await repo.enqueueEvent({ projectId: 3, externalLeadId: 'leadgen_rl_001', metaPageId: 'page_tozon_plaza_001', maxAttempts: 3 });
    const rlRes = await w1.processNextJob();
    expect(rlRes.outcome).toBe('RETRY_PENDING');
    expect(rlRes.errorCode).toBe('META_LEAD_ADS_RATE_LIMITED');

    // #19 Timeout exhausting max_attempts=2 -> DEAD_LETTER
    provider.addSyntheticLead({ externalLeadId: 'leadgen_to_001', platform: 'fb', pageId: 'page_tozon_plaza_001', fieldData: [] });
    provider.setFault('leadgen_to_001', 'TIMEOUT');
    const toEnq = await repo.enqueueEvent({ projectId: 3, externalLeadId: 'leadgen_to_001', metaPageId: 'page_tozon_plaza_001', maxAttempts: 2 });
    const to1 = await w1.processNextJob();
    expect(to1.outcome).toBe('RETRY_PENDING');
    await db.query(`UPDATE public.mkt_lead_ingest_queue SET next_retry_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [toEnq.event.id]);
    const to2 = await w1.processNextJob();
    expect(to2.outcome).toBe('DEAD_LETTER');

    // #20 & #21 DLQ listing + safe manual replay after fault fixed
    const dlqRows = await repo.listQueue({ projectIds: [3], statuses: ['DEAD_LETTER'] });
    expect(dlqRows.some(r => r.id === authEnq.event.id)).toBe(true);
    provider.setFault('leadgen_auth_fail', null); // fix auth error
    const replayed = await w1.replayDeadLetter(authEnq.event.id, { actorId: 1 });
    expect(replayed.status).toBe('RETRY_PENDING');
    const afterReplay = await w1.processNextJob();
    expect(afterReplay.outcome).toBe('COMPLETED');

    // #23 Zero secrets in logs / scrubSecretsAndPii
    const scrubbed = scrubSecretsAndPii(`Error with ${TEST_SECRET} Bearer EAAToken12345678901234567890 +992927000101`, [TEST_SECRET]);
    expect(scrubbed).not.toContain(TEST_SECRET);
    expect(scrubbed).not.toContain('EAAToken12345678901234567890');
    expect(scrubbed).not.toContain('+992927000101');

    // #24 Live Meta blocked when feature flags are OFF by default
    const defaultCfg = resolveLeadAdsConfig({});
    expect(defaultCfg.enabled).toBe(false);
    expect(defaultCfg.provider).toBe('mock');
    expect(() => assertLiveLeadAdsAllowed(defaultCfg)).toThrow(/MARKETING_LEAD_ADS_ENABLED=false/);

    // RBAC: existing matrix user does NOT get auto-granted marketing.leads.view
    const existingMatrixUser = { id: 10, role: 'MARKETING_MANAGER', is_active: true, permissions: ['access.v2', 'marketing.view'] };
    expect(hasLeadAdsPermission(existingMatrixUser, MARKETING_PERMISSIONS.LEADS_VIEW)).toBe(false);
    expect(hasLeadAdsPermission({ ...existingMatrixUser, permissions: ['access.v2', 'marketing.leads.view'] }, MARKETING_PERMISSIONS.LEADS_VIEW)).toBe(true);

    // #26 Business deduplication contract (no name merge, no cross-project merge, AMBIGUOUS held)
    expect(normalizePhoneE164('92 700-01-01')).toBe('+992927000101');
    const ambig = evaluateBusinessDeduplication({
      projectId: 3,
      normalizedPhone: '+992927000101',
      existingContactsByPhone: [{ id: 1, archived: false }, { id: 2, archived: false }],
    });
    expect(ambig.action).toBe('HOLD_AMBIGUOUS_CONTACT');
    const crossProj = evaluateBusinessDeduplication({
      projectId: 4,
      normalizedPhone: '+992927000101',
      existingContactsByPhone: [{ id: 1, archived: false }],
      existingActiveLeadsForProject: [{ id: 50, project_id: 3, stage: 'IN_PROGRESS' }],
    });
    expect(crossProj.action).toBe('CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT');

    await db.close();
  });
});
