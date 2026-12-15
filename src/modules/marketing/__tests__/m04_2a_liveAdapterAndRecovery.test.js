import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveLeadAdsConfig, scrubSecretsAndPii } from '../leadAds/leadAds.config.js';
import { LiveMetaLeadAdsProvider } from '../leadAds/liveMetaLeadAds.provider.js';
import { FormMappingRegistry } from '../leadAds/formMapping.service.js';
import { normalizeLeadPhone, normalizeMetaLead } from '../leadAds/leadNormalizer.service.js';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { LeadRecoverySyncService } from '../leadAds/recoverySync.service.js';
import { createSandboxCrmIntakeAdapter } from '../leadAds/crmReuse.adapters.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const readSql = (name) => readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8');

async function createPgliteM04() {
  const db = new PGlite();
  await db.exec(readSql('085_mkt_lead_channel_bindings.sql'));
  await db.exec(readSql('086_mkt_lead_ingest_queue.sql'));
  await db.exec(readSql('087_mkt_lead_touchpoints.sql'));
  await db.exec(readSql('088_mkt_deal_attributions.sql'));
  return db;
}

const FAKE_PAGE_TOKEN = 'EAASynthPageTokenSecret999888777666555';
const FAKE_ADS_READ_TOKEN = 'EAASynthAdsReadTokenSecret111222333444';

describe('M04.2A — Live Meta Lead Ads Read-Only Adapter, Normalizer & Recovery Sync (All 27 Checks)', () => {
  let server;
  let baseUrl;
  const receivedMethods = [];
  const receivedUrls = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      receivedMethods.push(req.method);
      receivedUrls.push(req.url);
      const url = new URL(req.url, 'http://127.0.0.1');
      const path = url.pathname;

      const json = (status, body, extraHeaders = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
        res.end(JSON.stringify(body));
      };

      // #1 Valid complete lead
      if (path.endsWith('/lg_complete_001')) {
        return json(200, {
          id: 'lg_complete_001',
          created_time: '2026-12-11T10:00:00+0000',
          form_id: 'form_plaza_001',
          ad_id: 'ad_plaza_001',
          adset_id: 'adset_plaza_001',
          campaign_id: 'camp_plaza_001',
          platform: 'ig',
          is_organic: false,
          field_data: [
            { name: 'full_name', values: ['Рустам Санҷишӣ'] },
            { name: 'phone_number', values: ['+992927001122'] },
          ],
        });
      }

      // #2 Incomplete lead (missing platform, campaign_id, is_organic; campaign name mentions Instagram but platform absent!)
      if (path.endsWith('/lg_incomplete_002')) {
        return json(200, {
          id: 'lg_incomplete_002',
          created_time: '2026-12-11T10:05:00+0000',
          form_id: 'form_plaza_001',
          campaign_name: 'Instagram Leads TOZON PLAZA',
          field_data: [{ name: 'first_name', values: ['Али'] }],
        });
      }

      // #7 Ad metadata enrichment (ads_read)
      if (path.endsWith('/ad_plaza_001')) {
        return json(200, {
          id: 'ad_plaza_001',
          name: 'TP36_DP00 — 36 мес',
          account_id: '1487124836940471',
          adset: { id: 'adset_plaza_001', name: 'Худжанд 25-45' },
          campaign: { id: 'camp_plaza_001', name: 'TOZON PLAZA Leads' },
        });
      }

      // #8 Ad metadata unavailable
      if (path.endsWith('/ad_unavailable_999')) {
        return json(403, { error: { code: 200, message: 'No ad metadata permission' } });
      }

      // Form metadata
      if (path.endsWith('/form_plaza_001')) {
        return json(200, {
          id: 'form_plaza_001',
          name: 'TOZON PLAZA 0% DP Form',
          status: 'ACTIVE',
          locale: 'ru_RU',
          questions: [{ key: 'full_name', type: 'FULL_NAME' }, { key: 'phone_number', type: 'PHONE' }],
        });
      }

      // #9 Paginated form leads (2 pages)
      if (path.endsWith('/form_plaza_001/leads')) {
        const after = url.searchParams.get('after');
        if (!after) {
          return json(200, {
            data: [
              { id: 'lg_rec_001', created_time: '2026-12-11T11:00:00.000Z', form_id: 'form_plaza_001', ad_id: 'ad_plaza_001', platform: 'fb', field_data: [] },
              { id: 'lg_rec_002', created_time: '2026-12-11T11:05:00.000Z', form_id: 'form_plaza_001', ad_id: 'ad_plaza_001', platform: 'ig', field_data: [] },
            ],
            paging: { cursors: { after: 'cursor_page_2' }, next: 'http://127.0.0.1/next' },
          });
        }
        return json(200, {
          data: [
            { id: 'lg_rec_003', created_time: '2026-12-11T11:10:00.000Z', form_id: 'form_plaza_001', ad_id: 'ad_plaza_001', platform: 'fb', field_data: [] },
          ],
          paging: {},
        });
      }

      // Validate connection (no lead PII)
      if (path.endsWith('/page_tozon_plaza_001')) {
        return json(200, { id: 'page_tozon_plaza_001', name: 'TOZON PLAZA Official' });
      }

      // #16-#20 Error simulations
      if (path.endsWith('/lg_err_invalid_token')) {
        return json(401, { error: { code: 190, message: 'Invalid OAuth access token.' } });
      }
      if (path.endsWith('/lg_err_expired_token')) {
        return json(401, { error: { code: 190, error_subcode: 463, message: 'Session has expired.' } });
      }
      if (path.endsWith('/lg_err_leads_access')) {
        return json(403, { error: { code: 200, message: 'CRM access has been revoked from Lead Access Manager.' } });
      }
      if (path.endsWith('/lg_err_page_access')) {
        return json(403, { error: { code: 283, message: 'Requires pages_read_engagement permission.' } });
      }
      if (path.endsWith('/lg_err_perm')) {
        return json(403, { error: { code: 10, message: 'Application does not have permission.' } });
      }
      if (path.endsWith('/lg_err_rate_limit')) {
        return json(429, { error: { code: 17, message: 'User request limit reached.' } }, { 'Retry-After': '45' });
      }
      if (path.endsWith('/lg_err_503')) {
        return json(503, { error: { code: 2, message: 'Service temporarily unavailable' } });
      }
      if (path.endsWith('/lg_err_timeout')) {
        setTimeout(() => json(200, { id: 'too_late' }), 1500);
        return;
      }

      return json(404, { error: { code: 100, message: 'Unsupported get request. Object does not exist.' } });
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise((r) => server.close(r));
    }
  });

  it('#1, #2, #7, #8, #16-#20, #23-#25 verifies LiveMetaLeadAdsProvider via local Mock HTTP Server (GET-only, all 11 error codes, fail-closed)', async () => {
    // #24 Fail-closed when feature flags are OFF by default
    const offProvider = new LiveMetaLeadAdsProvider({
      config: resolveLeadAdsConfig({}),
      pageAccessToken: FAKE_PAGE_TOKEN,
      baseUrl,
    });
    await expect(offProvider.getLeadById({ leadgenId: 'lg_complete_001' }))
      .rejects.toMatchObject({ code: 'MARKETING_LEAD_ADS_LIVE_DISABLED', statusCode: 503 });

    const liveConfig = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
    });
    const provider = new LiveMetaLeadAdsProvider({
      config: liveConfig,
      pageAccessToken: FAKE_PAGE_TOKEN,
      adsReadToken: FAKE_ADS_READ_TOKEN,
      baseUrl,
      timeoutMs: 600,
    });

    // #1 Complete lead retrieval
    const lead1 = await provider.getLeadById({ leadgenId: 'lg_complete_001', pageId: 'page_tozon_plaza_001' });
    expect(lead1.externalLeadId).toBe('lg_complete_001');
    expect(lead1.platform).toBe('ig');
    expect(lead1.campaignId).toBe('camp_plaza_001');

    // #2 Incomplete lead: NEVER guesses platform from campaign_name!
    const lead2 = await provider.getLeadById({ leadgenId: 'lg_incomplete_002', pageId: 'page_tozon_plaza_001' });
    expect(lead2.platform).toBe('UNKNOWN');
    expect(lead2.isOrganic).toBeNull();
    expect(lead2.campaignId).toBeNull();

    // #7 Ad metadata enrichment + #8 soft degradation when unavailable
    const adMeta = await provider.getAdMetadata({ adId: 'ad_plaza_001' });
    expect(adMeta.available).toBe(true);
    expect(adMeta.adAccountId).toBe('act_1487124836940471');
    expect(adMeta.campaignName).toBe('TOZON PLAZA Leads');

    const adMetaFail = await provider.getAdMetadata({ adId: 'ad_unavailable_999' });
    expect(adMetaFail.available).toBe(false);
    expect(adMetaFail.errorCode).toBe('METADATA_UNAVAILABLE');

    // Form metadata & validateConnection without PII
    const formMeta = await provider.getFormMetadata({ formId: 'form_plaza_001' });
    expect(formMeta.name).toBe('TOZON PLAZA 0% DP Form');
    const conn = await provider.validateConnection({ pageId: 'page_tozon_plaza_001' });
    expect(conn.connected).toBe(true);
    expect(conn.pageName).toBe('TOZON PLAZA Official');

    // #16-#20 Error classification
    await expect(provider.getLeadById({ leadgenId: 'lg_err_invalid_token' })).rejects.toMatchObject({ code: 'INVALID_TOKEN', retryable: false });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_expired_token' })).rejects.toMatchObject({ code: 'TOKEN_EXPIRED', retryable: false });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_leads_access' })).rejects.toMatchObject({ code: 'LEADS_ACCESS_DENIED', retryable: false });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_page_access' })).rejects.toMatchObject({ code: 'PAGE_ACCESS_DENIED', retryable: false });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_perm' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED', retryable: false });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_rate_limit' })).rejects.toMatchObject({ code: 'RATE_LIMIT', retryable: true, retryAfterSeconds: 45 });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_503' })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
    await expect(provider.getLeadById({ leadgenId: 'lg_err_timeout' })).rejects.toMatchObject({ code: 'NETWORK_TIMEOUT', retryable: true });
    await expect(provider.getLeadById({ leadgenId: 'lg_not_found_404' })).rejects.toMatchObject({ code: 'LEAD_NOT_FOUND', retryable: false });

    // #23 Tokens never appear in request URLs; #25 strictly GET-only
    expect(receivedUrls.every(u => !u.includes(FAKE_PAGE_TOKEN) && !u.includes(FAKE_ADS_READ_TOKEN))).toBe(true);
    expect(receivedMethods.every(m => m === 'GET')).toBe(true);
  });

  it('#3-#6, #13, #23, #27 verifies RU/TG Lead Normalizer, phone rules, unknown fields, missing required fields & Sandbox CRM business dedup', async () => {
    const registry = new FormMappingRegistry([{
      formId: 'form_plaza_001',
      projectId: 3,
      mappingVersion: '1.1.0',
      fields: [
        { metaFieldName: 'ному_насаб', crmFieldName: 'fullName', required: true },
        { metaFieldName: 'рақами_телефон', crmFieldName: 'phone', required: true },
      ],
    }]);

    // #3 & #5 RU/TG normalization + unknown field preserved safely
    const normTg = normalizeMetaLead({
      formId: 'form_plaza_001',
      fieldData: [
        { name: 'ному_насаб', values: ['Фарҳод Санҷишӣ'] },
        { name: 'рақами_телефон', values: ['92 700-11-22'] },
        { name: 'забон', values: ['Тоҷикӣ'] },
        { name: 'шумораи_ҳуҷра', values: ['2-ҳуҷрагӣ'] },
        { name: 'пешпардохт', values: ['0%'] },
        { name: 'муҳлат', values: ['36 моҳ'] },
        { name: 'custom_question_balcony', values: ['Бо балкон'] },
      ],
    }, { formMappingRegistry: registry });

    expect(normTg.status).toBe('READY');
    expect(normTg.contact.phoneE164).toBe('+992927001122');
    expect(normTg.contact.preferredLanguage).toBe('tg');
    expect(normTg.intent.rooms).toBe('2-ҳуҷрагӣ');
    expect(normTg.intent.extraAnswers.custom_question_balcony).toBe('Бо балкон');
    expect(normTg.unknownFields).toContain('custom_question_balcony');
    // No gender/nationality inferred from name
    expect(normTg.contact.gender).toBeUndefined();
    expect(normTg.contact.nationality).toBeUndefined();

    // #4 Phone normalization: TJ, international, and ambiguous foreign NOT prepended with +992!
    expect(normalizeLeadPhone('+7 (916) 123-45-67').e164).toBe('+79161234567');
    expect(normalizeLeadPhone('00998901234567').e164).toBe('+998901234567');
    const ambigForeign = normalizeLeadPhone('9161234567'); // 10-digit foreign without '+'
    expect(ambigForeign.e164).toBeNull();
    expect(ambigForeign.status).toBe('AMBIGUOUS_FOREIGN');

    // #6 Missing required fields -> NEEDS_REVIEW
    const missingReq = normalizeMetaLead({ formId: 'form_plaza_001', fieldData: [{ name: 'ному_насаб', values: ['Бе телефон'] }] }, { formMappingRegistry: registry });
    expect(missingReq.status).toBe('NEEDS_REVIEW');
    expect(missingReq.missingRequiredFields).toContain('phone');

    // #13 Sandbox CRM business deduplication adapter (all key scenarios, zero real CRM leads)
    const crmAdapter = createSandboxCrmIntakeAdapter({
      findMatchesByPhone: async () => [{ id: 501, project_id: 3, stage: 'IN_PROGRESS' }],
      resolveActiveContact: async () => ({ status: 'AMBIGUOUS', candidateIds: [11, 12] }),
    });
    const ambigRes = await crmAdapter.evaluateAndSimulateIntake({ projectId: 3, normalizedLead: normTg });
    expect(ambigRes.action).toBe('HOLD_AMBIGUOUS_CONTACT');
    expect(ambigRes.createdRealLead).toBe(false);

    // #23 Scrub PII in logs
    expect(scrubSecretsAndPii('Phone +992927001122 token ' + FAKE_PAGE_TOKEN, [FAKE_PAGE_TOKEN])).not.toContain('+992927001122');
  });

  it('#9-#12, #14, #15, #21, #22, #26 verifies Recovery Sync pagination/checkpoint/dedup, unknown form, multi-project & stale worker fencing in PGlite', async () => {
    const db = await createPgliteM04();
    await db.query(
      `INSERT INTO public.mkt_lead_channel_bindings (project_id, channel_type, meta_page_id, meta_ad_account_id, meta_form_id)
       VALUES
         (3, 'META_LEAD_ADS', 'page_tozon_plaza_001', 'act_1487124836940471', 'form_plaza_001'),
         (4, 'META_LEAD_ADS', 'page_tozon_tower_002', 'act_tower_002', 'form_tower_001')`,
    );

    const repo = new LeadQueueRepository(db);
    const liveConfig = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
    });
    const provider = new LiveMetaLeadAdsProvider({
      config: liveConfig,
      pageAccessToken: FAKE_PAGE_TOKEN,
      baseUrl,
    });
    const recovery = new LeadRecoverySyncService({ queueRepo: repo, provider, config: liveConfig });

    // #15 Unknown form / unmapped page rejected
    await expect(recovery.syncForm({ metaPageId: 'page_unknown_999', formId: 'form_unknown' }))
      .rejects.toMatchObject({ code: 'RECOVERY_BINDING_NOT_FOUND', statusCode: 422 });

    // #9 & #10 Paginated Recovery Sync (2 pages -> 3 leads) + checkpoint saved
    const rep1 = await recovery.syncForm({ metaPageId: 'page_tozon_plaza_001', formId: 'form_plaza_001', maxPages: 5 });
    expect(rep1.pagesFetched).toBe(2);
    expect(rep1.newEnqueued).toBe(3);
    expect(rep1.duplicates).toBe(0);
    expect(rep1.checkpointIso).toBe('2026-12-11T11:10:00.000Z');
    expect(recovery.getCheckpoint(3, 'form_plaza_001')).toBe('2026-12-11T11:10:00.000Z');

    // #11 & #12 Repeat sync -> 100% deduplicated at DB level
    const rep2 = await recovery.syncForm({ metaPageId: 'page_tozon_plaza_001', formId: 'form_plaza_001', maxPages: 5 });
    expect(rep2.newEnqueued).toBe(0);
    expect(rep2.duplicates).toBe(3);

    // #14 Multi-project isolation: project 4 sees 0 leads from project 3
    const proj4Queue = await repo.listQueue({ projectIds: [4] });
    expect(proj4Queue).toHaveLength(0);

    // #21 & #22 Stale worker fencing token: worker-A claims attempt=1, lease expires, recovered, worker-B claims attempt=2 -> worker-A CANNOT complete!
    const claimedA = await repo.claimNextJob({ workerId: 'worker-A', leaseSeconds: 30 });
    expect(claimedA.attempts).toBe(1);
    await db.query(`UPDATE public.mkt_lead_ingest_queue SET lease_expires_at = NOW() - INTERVAL '2 minutes' WHERE id = $1`, [claimedA.id]);
    const recovered = await repo.recoverStuckJobs();
    expect(recovered.some(r => r.id === claimedA.id)).toBe(true);

    const claimedB = await repo.claimNextJob({ workerId: 'worker-B', leaseSeconds: 30 });
    expect(claimedB.id).toBe(claimedA.id);
    expect(claimedB.attempts).toBe(2);

    // Stale worker-A (attempt=1) tries to complete -> FENCED OUT (returns null)!
    const staleComplete = await repo.markCompleted(claimedA.id, { workerId: 'worker-A', expectedAttempt: 1 });
    expect(staleComplete).toBeNull();

    // Active worker-B (attempt=2) completes cleanly!
    const validComplete = await repo.markCompleted(claimedB.id, { workerId: 'worker-B', expectedAttempt: 2 });
    expect(validComplete.status).toBe('COMPLETED');

    await db.close();
  });
});
