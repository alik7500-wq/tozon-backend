import { computeMarketingKpis } from './contracts/marketing.contracts.js';
import { resolveDushanbePeriod } from './adapters/meta/metaMarketingPlatform.adapter.js';
import {
  TOZON_PLAZA_PROJECT_ID,
  createMarketingPlatformAdapter,
  resolveMarketingConfig,
} from './config/marketingConfig.js';
import { canAccessMarketing, hasProjectMarketingAccess } from './rbac/marketingAccess.js';
import { MarketingPermissionError } from './errors/marketingErrors.js';

export class MarketingService {
  constructor({ adapter = null, config = null } = {}) {
    this._config = config || resolveMarketingConfig();
    this._adapter = adapter || createMarketingPlatformAdapter(this._config);
    this._lastSyncedAt = null;
    this._lastError = null;
  }

  getMode() {
    return this._adapter.isMock ? 'mock' : 'live';
  }

  getConfiguredAccountId() {
    return this._config.adAccountId;
  }

  _assertUserAccess(user, projectId = TOZON_PLAZA_PROJECT_ID) {
    if (!canAccessMarketing(user)) {
      throw new MarketingPermissionError('Нет доступа к разделу Маркетинг', {
        code: 'MARKETING_FORBIDDEN',
        statusCode: 403,
      });
    }
    if (!hasProjectMarketingAccess(user, projectId)) {
      throw new MarketingPermissionError('Нет проектного доступа к рекламным данным ЖК TOZON PLAZA', {
        code: 'MARKETING_PROJECT_FORBIDDEN',
        statusCode: 403,
      });
    }
  }

  _resolveTargetAccountId(requestedAccountId) {
    const target = String(requestedAccountId || this._config.adAccountId || '').trim();
    if (target !== this._config.adAccountId) {
      throw new MarketingPermissionError('Доступ разрешён только к рекламному аккаунту ЖК TOZON PLAZA', {
        code: 'MARKETING_ACCOUNT_NOT_ALLOWED',
        statusCode: 403,
      });
    }
    return target;
  }

  async getStatus(user, { forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const accountId = this._config.adAccountId;
    const tokenHealth = await this._adapter.checkTokenHealth({ forceRefresh });
    let account = null;
    let rateLimit = null;

    if (tokenHealth.isValid) {
      const accRes = await this._adapter.getAdAccount(accountId, { forceRefresh });
      account = accRes.item;
      rateLimit = accRes.rateLimit;
      this._lastSyncedAt = new Date().toISOString();
      this._lastError = null;
    }

    return {
      mode: this.getMode(),
      projectId: TOZON_PLAZA_PROJECT_ID,
      projectName: 'ЖК TOZON PLAZA',
      connected: tokenHealth.isValid,
      tokenStatus: tokenHealth.status,
      grantedScopes: tokenHealth.grantedScopes,
      account,
      lastSyncedAt: this._lastSyncedAt,
      rateLimit,
    };
  }

  async getOverview(user, { period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });

    const tokenHealth = await this._adapter.checkTokenHealth({ forceRefresh });
    if (!tokenHealth.isValid) {
      return {
        mode: this.getMode(),
        projectId: TOZON_PLAZA_PROJECT_ID,
        projectName: 'ЖК TOZON PLAZA',
        connected: false,
        tokenStatus: tokenHealth.status,
        account: null,
        period: range,
        summary: computeMarketingKpis([]),
        campaigns: [],
        counts: { campaigns: 0, adSets: 0, ads: 0, insightRows: 0 },
        isEmpty: true,
        lastSyncedAt: this._lastSyncedAt,
        rateLimit: null,
      };
    }

    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const currency = accRes.item.currency;

    const [campaignsRes, adSetsRes, adsRes, insightsRes] = await Promise.all([
      this._adapter.listCampaigns(targetAccountId, { forceRefresh, currency }),
      this._adapter.listAdSets(targetAccountId, { forceRefresh, currency }),
      this._adapter.listAds(targetAccountId, { forceRefresh }),
      this._adapter.getDailyInsights(targetAccountId, {
        period: range.period,
        dateFrom: range.since,
        dateTo: range.until,
        level: 'campaign',
        currency,
        forceRefresh,
      }),
    ]);

    const summary = computeMarketingKpis(insightsRes.items);
    this._lastSyncedAt = new Date().toISOString();
    this._lastError = null;

    return {
      mode: this.getMode(),
      projectId: TOZON_PLAZA_PROJECT_ID,
      projectName: 'ЖК TOZON PLAZA',
      connected: true,
      tokenStatus: tokenHealth.status,
      account: accRes.item,
      period: range,
      summary,
      campaigns: campaignsRes.items,
      counts: {
        campaigns: campaignsRes.items.length,
        adSets: adSetsRes.items.length,
        ads: adsRes.items.length,
        insightRows: insightsRes.items.length,
      },
      isEmpty: campaignsRes.items.length === 0 && insightsRes.items.length === 0,
      lastSyncedAt: this._lastSyncedAt,
      rateLimit: insightsRes.rateLimit || accRes.rateLimit,
    };
  }

  async getCampaigns(user, { accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    return this._adapter.listCampaigns(targetAccountId, { forceRefresh, currency: accRes.item.currency });
  }

  async getAdSets(user, { accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    return this._adapter.listAdSets(targetAccountId, { forceRefresh, currency: accRes.item.currency });
  }

  async getAds(user, { accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    return this._adapter.listAds(targetAccountId, { forceRefresh });
  }

  async getInsights(user, { period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const res = await this._adapter.getDailyInsights(targetAccountId, {
      period: range.period,
      dateFrom: range.since,
      dateTo: range.until,
      level: 'campaign',
      currency: accRes.item.currency,
      forceRefresh,
    });
    return {
      period: range,
      currency: accRes.item.currency,
      summary: computeMarketingKpis(res.items),
      items: res.items,
      rateLimit: res.rateLimit,
    };
  }
}
