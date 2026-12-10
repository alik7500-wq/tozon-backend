import { describe, it, expect, vi } from 'vitest';
import {
  MetaMarketingPlatformAdapter,
  resolveDushanbePeriod,
} from '../adapters/meta/metaMarketingPlatform.adapter.js';
import { computeMarketingKpis } from '../contracts/marketing.contracts.js';
import {
  MarketingApiError,
  MarketingAuthError,
  MarketingNotImplementedError,
  MarketingPermissionError,
  MarketingRateLimitError,
} from '../errors/marketingErrors.js';
import {
  createMarketingPlatformAdapter,
  resolveMarketingConfig,
} from '../config/marketingConfig.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(Object.entries(headers)),
    text: async () => JSON.stringify(body),
  };
}

const ALLOWED_ID = 'act_1487124836940471';
const FAKE_TOKEN = 'EAATEST_FAKE_TOKEN_NEVER_REAL_1234567890';

function makeAdapter(fetchFn, extra = {}) {
  return new MetaMarketingPlatformAdapter({
    accessToken: FAKE_TOKEN,
    adAccountId: ALLOWED_ID,
    appId: '1693612795557994',
    fetchFn,
    sleepFn: async () => {},
    retryBaseDelayMs: 1,
    timeoutMs: 500,
    cacheTtlMs: 60000,
    ...extra,
  });
}

describe('MetaMarketingPlatformAdapter (Live Read-Only with HTTP stubs)', () => {
  it('forbids access to any foreign ad account before making any HTTP call', async () => {
    const fetchFn = vi.fn();
    const adapter = makeAdapter(fetchFn);

    await expect(adapter.getAdAccount('act_999999999999')).rejects.toBeInstanceOf(MarketingPermissionError);
    await expect(adapter.listCampaigns('act_999999999999')).rejects.toBeInstanceOf(MarketingPermissionError);
    await expect(adapter.getDailyInsights('act_999999999999')).rejects.toBeInstanceOf(MarketingPermissionError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('blocks all write methods and non-GET HTTP methods', async () => {
    const fetchFn = vi.fn();
    const adapter = makeAdapter(fetchFn);

    await expect(adapter.createCampaign()).rejects.toBeInstanceOf(MarketingNotImplementedError);
    await expect(adapter.updateCampaignBudget()).rejects.toBeInstanceOf(MarketingNotImplementedError);
    await expect(adapter.setCampaignStatus()).rejects.toBeInstanceOf(MarketingNotImplementedError);
    await expect(adapter._graphGetUrl('https://graph.facebook.com/v25.0/me', 'POST')).rejects.toBeInstanceOf(MarketingNotImplementedError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fetches ad account, paginated campaigns, adsets, ads, and non-empty insights with KPIs', async () => {
    const fetchFn = vi.fn(async (url, init) => {
      expect(init.method).toBe('GET');
      expect(init.headers.Authorization).toBe(`Bearer ${FAKE_TOKEN}`);

      if (url.includes(`/${ALLOWED_ID}?`)) {
        return jsonResponse({
          id: ALLOWED_ID,
          account_id: '1487124836940471',
          name: 'TOZON PLAZA — Ads',
          account_status: 1,
          currency: 'USD',
          timezone_name: 'Asia/Dushanbe',
        }, { headers: { 'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 5 }) } });
      }
      if (url.includes('/campaigns') && !url.includes('after=page2')) {
        return jsonResponse({
          data: [{
            id: 'c_1', name: 'Campaign 1', status: 'ACTIVE', effective_status: 'ACTIVE',
            objective: 'OUTCOME_LEADS', special_ad_categories: [], daily_budget: '5000',
          }],
          paging: { next: `https://graph.facebook.com/v25.0/${ALLOWED_ID}/campaigns?after=page2` },
        });
      }
      if (url.includes('after=page2')) {
        return jsonResponse({
          data: [{
            id: 'c_2', name: 'Campaign 2', status: 'PAUSED', effective_status: 'PAUSED',
            objective: 'OUTCOME_TRAFFIC', special_ad_categories: [], daily_budget: '2500',
          }],
        });
      }
      if (url.includes('/adsets')) {
        return jsonResponse({
          data: [{
            id: 'as_1', campaign_id: 'c_1', name: 'AdSet 1', status: 'ACTIVE',
            effective_status: 'ACTIVE', optimization_goal: 'LEAD_GENERATION', daily_budget: '5000',
          }],
        });
      }
      if (url.includes('/ads')) {
        return jsonResponse({
          data: [{
            id: 'ad_1', adset_id: 'as_1', campaign_id: 'c_1', name: 'Ad 1',
            status: 'ACTIVE', effective_status: 'ACTIVE',
          }],
        });
      }
      if (url.includes('/insights')) {
        return jsonResponse({
          data: [
            {
              campaign_id: 'c_1',
              date_start: '2026-12-09',
              spend: '42.50',
              impressions: '10000',
              reach: '8200',
              clicks: '250',
              inline_link_clicks: '210',
              actions: [
                { action_type: 'lead', value: '10' },
                { action_type: 'onsite_conversion.lead_grouped', value: '10' },
              ],
            },
            {
              campaign_id: 'c_2',
              date_start: '2026-12-10',
              spend: '17.50',
              impressions: '5000',
              reach: '4000',
              clicks: '100',
              inline_link_clicks: '80',
              actions: [
                { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '5' },
              ],
            },
          ],
        }, { headers: { 'x-fb-ads-insights-throttle': JSON.stringify({ app_id_util_pct: 4, acc_id_util_pct: 6 }) } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = makeAdapter(fetchFn);

    const acc = await adapter.getAdAccount(ALLOWED_ID);
    expect(acc.item.name).toBe('TOZON PLAZA — Ads');
    expect(acc.item.currency).toBe('USD');
    expect(acc.item.timezoneName).toBe('Asia/Dushanbe');

    // Second call uses cache (no extra fetch)
    const callsBeforeCache = fetchFn.mock.calls.length;
    await adapter.getAdAccount(ALLOWED_ID);
    expect(fetchFn.mock.calls.length).toBe(callsBeforeCache);

    // Pagination fetches both pages
    const camps = await adapter.listCampaigns(ALLOWED_ID);
    expect(camps.items).toHaveLength(2);
    expect(camps.pagesFetched).toBe(2);

    const adSets = await adapter.listAdSets(ALLOWED_ID);
    expect(adSets.items).toHaveLength(1);

    const ads = await adapter.listAds(ALLOWED_ID);
    expect(ads.items).toHaveLength(1);

    const insights = await adapter.getDailyInsights(ALLOWED_ID, { period: 'last_7d' });
    expect(insights.items).toHaveLength(2);
    expect(insights.items[0].spendMinor).toBe(4250);
    expect(insights.items[0].platformLeads).toBe(10); // no double counting
    expect(insights.items[1].platformLeads).toBe(0); // messaging is NOT a lead
    expect(insights.items[1].resultsCount).toBe(5); // messaging counts as result

    const kpis = computeMarketingKpis(insights.items);
    expect(kpis.spendMinor).toBe(6000);
    expect(kpis.impressions).toBe(15000);
    expect(kpis.reach).toBeNull(); // M02 accuracy rule: never sum unique reach across days/campaigns
    expect(computeMarketingKpis(insights.items, { aggregatedReach: 10500 }).reach).toBe(10500);
    expect(kpis.clicks).toBe(350);
    expect(kpis.ctrPct).toBe(2.33);
    expect(kpis.cpcMinor).toBe(17);
    expect(kpis.cpmMinor).toBe(400);
    expect(kpis.platformLeads).toBe(10);
    expect(kpis.cplMinor).toBe(600);
    expect(kpis.resultsCount).toBe(15);
    expect(kpis.costPerResultMinor).toBe(400);
  });

  it('keeps CPL null when there are no reliable lead actions', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({
      data: [{
        campaign_id: 'c_2',
        date_start: '2026-12-10',
        spend: '20.00',
        impressions: '4000',
        reach: '3000',
        clicks: '80',
        actions: [{ action_type: 'link_click', value: '80' }],
      }],
    }));
    const adapter = makeAdapter(fetchFn);
    const insights = await adapter.getDailyInsights(ALLOWED_ID);
    const kpis = computeMarketingKpis(insights.items);
    expect(kpis.platformLeads).toBe(0);
    expect(kpis.cplMinor).toBeNull();
  });

  it('retries bounded times on rate limits (429 / code 17) and succeeds when upstream recovers', async () => {
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls += 1;
      if (calls < 3) {
        return jsonResponse({ error: { code: 17, message: 'User request limit reached' } }, { status: 429 });
      }
      return jsonResponse({ data: [] });
    });
    const adapter = makeAdapter(fetchFn, { maxRetries: 2 });
    const res = await adapter.listCampaigns(ALLOWED_ID);
    expect(res.items).toEqual([]);
    expect(calls).toBe(3);
  });

  it('throws MarketingRateLimitError after exhausting retries', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: { code: 613, message: 'Calls rate limit' } }, { status: 429 }));
    const adapter = makeAdapter(fetchFn, { maxRetries: 1 });
    await expect(adapter.listCampaigns(ALLOWED_ID)).rejects.toBeInstanceOf(MarketingRateLimitError);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('handles AbortError timeouts with bounded retries and never leaks token in error message', async () => {
    const fetchFn = vi.fn(async () => {
      const err = new Error(`aborted with ${FAKE_TOKEN}`);
      err.name = 'AbortError';
      throw err;
    });
    const adapter = makeAdapter(fetchFn, { maxRetries: 1 });
    try {
      await adapter.listCampaigns(ALLOWED_ID);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(MarketingApiError);
      expect(err.code).toBe('MARKETING_UPSTREAM_TIMEOUT');
      expect(err.statusCode).toBe(504);
      expect(err.message).not.toContain(FAKE_TOKEN);
    }
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('detects expired/invalid token (code 190) without retrying', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: { code: 190, message: 'Invalid OAuth access token' } }, { status: 401 }));
    const adapter = makeAdapter(fetchFn, { maxRetries: 2 });

    const health = await adapter.checkTokenHealth();
    expect(health.isValid).toBe(false);
    expect(health.status).toBe('EXPIRED');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    await expect(adapter.listCampaigns(ALLOWED_ID)).rejects.toBeInstanceOf(MarketingAuthError);
  });

  it('switches cleanly between mock and live adapters via config factory', () => {
    const mockCfg = resolveMarketingConfig({ MARKETING_ADAPTER_MODE: 'mock' }, { allowLocalFile: false });
    expect(mockCfg.mode).toBe('mock');
    expect(createMarketingPlatformAdapter(mockCfg).isMock).toBe(true);

    const liveCfg = resolveMarketingConfig({
      MARKETING_ADAPTER_MODE: 'live',
      META_ACCESS_TOKEN: FAKE_TOKEN,
      META_AD_ACCOUNT_ID: ALLOWED_ID,
      META_APP_ID: '1693612795557994',
    }, { allowLocalFile: false });
    expect(liveCfg.mode).toBe('live');
    expect(createMarketingPlatformAdapter(liveCfg).isMock).toBe(false);
  });

  it('resolves Asia/Dushanbe period ranges accurately', () => {
    const fixedNow = new Date('2026-12-10T20:00:00.000Z'); // 2026-12-11 01:00 in Asia/Dushanbe!
    const today = resolveDushanbePeriod({ period: 'today', now: fixedNow });
    expect(today).toEqual({ since: '2026-12-11', until: '2026-12-11', period: 'today' });

    const last7 = resolveDushanbePeriod({ period: 'last_7d', now: fixedNow });
    expect(last7).toEqual({ since: '2026-12-05', until: '2026-12-11', period: 'last_7d' });

    const thisMonth = resolveDushanbePeriod({ period: 'this_month', now: fixedNow });
    expect(thisMonth).toEqual({ since: '2026-12-01', until: '2026-12-11', period: 'this_month' });
  });
});
