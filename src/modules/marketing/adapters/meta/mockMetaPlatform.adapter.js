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

/**
 * Deterministic in-memory mock implementation of AdPlatformAdapter for M00.2/M01 sandbox.
 * IMPORTANT: Passing tests with this adapter verifies contracts, error handling, and RBAC ONLY.
 * It NEVER substitutes for real Meta Graph API verification.
 */
export class MockMetaPlatformAdapter extends AdPlatformAdapter {
  constructor(options = {}) {
    super();
    this.isMock = true;
    this.accounts = options.accounts ?? [SANDBOX_TOZON_PLAZA_ACCOUNT];
    this.campaigns = options.campaigns ?? SANDBOX_CAMPAIGNS;
    this.adSets = options.adSets ?? [];
    this.ads = options.ads ?? [];
    this.insights = options.insights ?? SANDBOX_INSIGHTS_DAILY;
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

  async listAdSets(externalAccountId) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.adSets.filter(s => s.externalAccountId === externalAccountId);
    return {
      items: filtered.map(s => AdSetSchema.parse(s)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }

  async listAds(externalAccountId) {
    this._maybeThrowSimulatedFailure();
    const filtered = this.ads.filter(a => a.externalAccountId === externalAccountId);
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

  async listPages() {
    this._maybeThrowSimulatedFailure();
    return {
      items: this.pages.map(p => PageSummarySchema.parse(p)),
      rateLimit: parseMetaRateLimitHeaders(this.rateLimitHeaders),
      isMock: true,
    };
  }
}
