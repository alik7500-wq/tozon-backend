import { AdPlatformAdapter } from '../adPlatform.interface.js';
import {
  AdAccountSchema,
  AdSchema,
  AdSetSchema,
  CampaignSchema,
  DailyInsightSchema,
  PageSummarySchema,
  TokenHealthSchema,
} from '../../contracts/marketing.contracts.js';
import {
  classifyMetaGraphError,
  parseMetaRateLimitHeaders,
} from '../../errors/marketingErrors.js';
import {
  SANDBOX_CAMPAIGNS,
  SANDBOX_INSIGHTS_DAILY,
  SANDBOX_META_APP_ID,
  SANDBOX_PAGES,
  SANDBOX_TOZON_PLAZA_ACCOUNT,
} from '../../fixtures/metaSandbox.fixtures.js';

export const M01_REQUIRED_META_SCOPES = Object.freeze(['ads_read']);

export class MockMetaPlatformAdapter extends AdPlatformAdapter {
  constructor(options = {}) {
    super();
    this.isMock = true;
    this.accounts = options.accounts ?? [SANDBOX_TOZON_PLAZA_ACCOUNT];
    this.campaigns = options.campaigns ?? SANDBOX_CAMPAIGNS;
    this.adSets = options.adSets ?? [
      {
        externalAdSetId: 'as_900001',
        externalCampaignId: '238500000001',
        externalAccountId: 'act_9000000001',
        platform: 'META',
        organizationId: 1,
        name: 'Душанбе 25–55 · Семьи · 2к квартиры',
        status: 'ACTIVE',
        effectiveStatus: 'ACTIVE',
        optimizationGoal: 'LEAD_GENERATION',
        dailyBudgetMinor: 5000,
        currency: 'USD',
      },
    ];
    this.ads = options.ads ?? [
      {
        externalAdId: 'ad_900001',
        externalAdSetId: 'as_900001',
        externalCampaignId: '238500000001',
        externalAccountId: 'act_9000000001',
        platform: 'META',
        organizationId: 1,
        name: 'Видео-обзор планировки 62.5 м² (RU)',
        status: 'ACTIVE',
        effectiveStatus: 'ACTIVE',
      },
    ];
    this.insights = options.insights ?? SANDBOX_INSIGHTS_DAILY;
    this.periodAccountReach = options.periodAccountReach ?? 18400; // Strictly < sum of daily reach (24100)
    this.pages = options.pages ?? SANDBOX_PAGES;
    this.grantedScopes = options.grantedScopes ?? ['ads_read', 'pages_show_list'];
    this.simulateFailure = options.simulateFailure ?? null;
    this.rateLimitHeaders = options.rateLimitHeaders ?? {
      'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 12 }),
      'x-fb-ads-insights-throttle': JSON.stringify({ app_id_util_pct: 8, acc_id_util_pct: 10 }),
    };
  }

  getPlatform() {
    return 'META';
  }

  _maybeThrowSimulatedFailure() {
    if (!this.simulateFailure) return;
    if (this.simulateFailure === 'RATE_LIMIT') {
      throw classifyMetaGraphError({ httpStatus: 429, metaError: { code: 17 } });
    }
    if (this.simulateFailure === 'EXPIRED_TOKEN') {
      throw classifyMetaGraphError({ httpStatus: 401, metaError: { code: 190 } });
    }
    if (this.simulateFailure === 'PERMISSION_DENIED') {
      throw classifyMetaGraphError({ httpStatus: 403, metaError: { code: 200 } });
    }
    if (this.simulateFailure === 'UPSTREAM_503') {
      throw classifyMetaGraphError({ httpStatus: 503, metaError: { code: 2 } });
    }
  }

  async checkTokenHealth() {
    this._maybeThrowSimulatedFailure();
    const missingRequiredScopes = M01_REQUIRED_META_SCOPES.filter(s => !this.grantedScopes.includes(s));
    const isValid = missingRequiredScopes.length === 0;
    return TokenHealthSchema.parse({
      platform: 'META',
      isValid,
      status: isValid ? 'ACTIVE' : 'ERROR',
      appId: SANDBOX_META_APP_ID,
      expiresAt: null,
      grantedScopes: [...this.grantedScopes],
      missingRequiredScopes,
      checkedAt: new Date().toISOString(),
      isMock: true,
    });
  }

  async listAdAccounts() {
    this._maybeThrowSimulatedFailure();
    return {
      items: this.accounts.map(acc => AdAccountSchema.parse(acc)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async getAdAccount(externalAccountId) {
    this._maybeThrowSimulatedFailure();
    const match = this.accounts.find(a => a.externalAccountId === externalAccountId);
    if (!match) {
      throw classifyMetaGraphError({ httpStatus: 404, metaError: { code: 100 } });
    }
    return {
      item: AdAccountSchema.parse(match),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async listCampaigns(externalAccountId) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.campaigns.filter(c => c.externalAccountId === externalAccountId);
    return {
      items: filtered.map(c => CampaignSchema.parse(c)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async listAdSets(externalAccountId, { campaignId = null } = {}) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.adSets.filter(s =>
      s.externalAccountId === externalAccountId && (!campaignId || s.externalCampaignId === campaignId),
    );
    return {
      items: filtered.map(s => AdSetSchema.parse(s)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async listAds(externalAccountId, { campaignId = null, adSetId = null } = {}) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.ads.filter(a =>
      a.externalAccountId === externalAccountId
      && (!campaignId || a.externalCampaignId === campaignId)
      && (!adSetId || a.externalAdSetId === adSetId),
    );
    return {
      items: filtered.map(a => AdSchema.parse(a)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async getDailyInsights(externalAccountId, { dateFrom = null, dateTo = null } = {}) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.insights.filter(row => {
      if (row.externalAccountId !== externalAccountId) return false;
      if (dateFrom && row.metricDate < dateFrom) return false;
      if (dateTo && row.metricDate > dateTo) return false;
      return true;
    });
    return {
      items: filtered.map(r => DailyInsightSchema.parse(r)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async getPeriodInsights(externalAccountId, { dateFrom = null, dateTo = null, level = 'account' } = {}) {
    this._maybeThrowSimulatedFailure();
    const daily = (await this.getDailyInsights(externalAccountId, { dateFrom, dateTo })).items;
    if (daily.length === 0) {
      return { items: [], rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders), isMock: true };
    }

    if (level === 'account') {
      const spendMinor = daily.reduce((s, r) => s + r.spendMinor, 0);
      const impressions = daily.reduce((s, r) => s + r.impressions, 0);
      const clicks = daily.reduce((s, r) => s + r.clicks, 0);
      const inlineLinkClicks = daily.reduce((s, r) => s + r.inlineLinkClicks, 0);
      const platformLeads = daily.reduce((s, r) => s + r.platformLeads, 0);
      const reach = Math.min(impressions, this.periodAccountReach);
      return {
        items: [DailyInsightSchema.parse({
          externalAccountId,
          externalCampaignId: 'account',
          grain: 'ACCOUNT',
          metricDate: dateFrom || daily[0].metricDate,
          currency: daily[0].currency,
          spendMinor,
          impressions,
          reach,
          frequency: reach > 0 ? Number((impressions / reach).toFixed(2)) : null,
          clicks,
          inlineLinkClicks,
          platformLeads,
          resultsCount: platformLeads,
        })],
        rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
        isMock: true,
      };
    }

    // Group by campaignId for campaign-level period summary (deduplicated reach per campaign)
    const byCamp = new Map();
    for (const r of daily) {
      const cur = byCamp.get(r.externalCampaignId) || {
        externalAccountId,
        externalCampaignId: r.externalCampaignId,
        grain: 'CAMPAIGN',
        metricDate: dateFrom || r.metricDate,
        currency: r.currency,
        spendMinor: 0,
        impressions: 0,
        reach: 0,
        clicks: 0,
        inlineLinkClicks: 0,
        platformLeads: 0,
        resultsCount: 0,
      };
      cur.spendMinor += r.spendMinor;
      cur.impressions += r.impressions;
      cur.reach = Math.max(cur.reach, r.reach); // deduplicated mock reach (never summed)
      cur.clicks += r.clicks;
      cur.inlineLinkClicks += r.inlineLinkClicks;
      cur.platformLeads += r.platformLeads;
      cur.resultsCount += r.resultsCount > 0 ? r.resultsCount : r.platformLeads;
      byCamp.set(r.externalCampaignId, cur);
    }

    return {
      items: [...byCamp.values()].map(x => DailyInsightSchema.parse({
        ...x,
        frequency: x.reach > 0 ? Number((x.impressions / x.reach).toFixed(2)) : null,
      })),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async listPages() {
    this._maybeThrowSimulatedFailure();
    return {
      items: this.pages.map(p => PageSummarySchema.parse(p)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }
}
