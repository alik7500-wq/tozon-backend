import { computeMarketingKpis, computePeriodComparison } from './contracts/marketing.contracts.js';
import {
  resolveDushanbePeriod,
  resolvePreviousPeriod,
} from './adapters/meta/metaMarketingPlatform.adapter.js';
import {
  TOZON_PLAZA_PROJECT_ID,
  createMarketingPlatformAdapter,
  resolveMarketingConfig,
} from './config/marketingConfig.js';
import { canAccessMarketing, hasProjectMarketingAccess } from './rbac/marketingAccess.js';
import { MarketingPermissionError } from './errors/marketingErrors.js';
import { buildCampaignsExcelBuffer } from './export/marketingExcel.service.js';

function buildDailySeries(rows = []) {
  const byDate = new Map();
  for (const r of rows) {
    const cur = byDate.get(r.metricDate) || {
      date: r.metricDate,
      spendMinor: 0,
      impressions: 0,
      clicks: 0,
      inlineLinkClicks: 0,
      platformLeads: 0,
      resultsCount: 0,
    };
    cur.spendMinor += r.spendMinor;
    cur.impressions += r.impressions;
    cur.clicks += r.clicks;
    cur.inlineLinkClicks += r.inlineLinkClicks;
    cur.platformLeads += r.platformLeads;
    cur.resultsCount += r.resultsCount > 0 ? r.resultsCount : r.platformLeads;
    byDate.set(r.metricDate, cur);
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(d => ({
      ...d,
      ctrPct: d.impressions > 0 ? Number(((d.clicks / d.impressions) * 100).toFixed(2)) : null,
      linkCtrPct: d.impressions > 0 ? Number(((d.inlineLinkClicks / d.impressions) * 100).toFixed(2)) : null,
      cplMinor: d.platformLeads > 0 ? Math.round(d.spendMinor / d.platformLeads) : null,
    }));
}

export class MarketingService {
  constructor({ adapter = null, config = null } = {}) {
    this._config = config || resolveMarketingConfig();
    this._adapter = adapter || createMarketingPlatformAdapter(this._config);
    this._lastSyncedAt = null;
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
    }

    return {
      mode: this.getMode(),
      projectId: TOZON_PLAZA_PROJECT_ID,
      projectName: 'ЖК TOZON PLAZA',
      connected: tokenHealth.isValid,
      tokenStatus: tokenHealth.status,
      appId: tokenHealth.appId,
      businessId: this._config.businessId || null,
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
    const prevRange = resolvePreviousPeriod(range);

    const tokenHealth = await this._adapter.checkTokenHealth({ forceRefresh });
    if (!tokenHealth.isValid) {
      return {
        mode: this.getMode(),
        projectId: TOZON_PLAZA_PROJECT_ID,
        projectName: 'ЖК TOZON PLAZA',
        connected: false,
        tokenStatus: tokenHealth.status,
        appId: tokenHealth.appId,
        grantedScopes: tokenHealth.grantedScopes,
        account: null,
        period: range,
        previousPeriod: prevRange,
        summary: computeMarketingKpis([], { activeCampaignsCount: 0 }),
        previousSummary: computeMarketingKpis([], { activeCampaignsCount: 0 }),
        comparison: null,
        dailySeries: [],
        campaigns: [],
        counts: { campaigns: 0, activeCampaigns: 0, adSets: 0, ads: 0, insightRows: 0 },
        dataState: 'EMPTY',
        isEmpty: true,
        lastSyncedAt: this._lastSyncedAt,
        rateLimit: null,
      };
    }

    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const currency = accRes.item.currency;

    const [
      campaignsRes,
      adSetsRes,
      adsRes,
      dailyInsightsRes,
      accountPeriodRes,
      campaignPeriodRes,
      prevAccountPeriodRes,
    ] = await Promise.all([
      this._adapter.listCampaigns(targetAccountId, { forceRefresh, currency }),
      this._adapter.listAdSets(targetAccountId, { forceRefresh, currency }),
      this._adapter.listAds(targetAccountId, { forceRefresh }),
      this._adapter.getDailyInsights(targetAccountId, {
        period: range.period, dateFrom: range.since, dateTo: range.until, level: 'campaign', currency, forceRefresh,
      }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: range.since, dateTo: range.until, level: 'account', currency, forceRefresh,
      }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: range.since, dateTo: range.until, level: 'campaign', currency, forceRefresh,
      }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: prevRange.since, dateTo: prevRange.until, level: 'account', currency, forceRefresh,
      }),
    ]);

    const activeCampaignsCount = campaignsRes.items.filter(c => c.status === 'ACTIVE').length;

    // True deduplicated Meta reach & frequency from account-level period query (NEVER summed!)
    const accPeriodRow = accountPeriodRes.items[0] || null;
    const summary = accPeriodRow
      ? computeMarketingKpis([accPeriodRow], {
        aggregatedReach: accPeriodRow.reach,
        aggregatedFrequency: accPeriodRow.frequency ?? null,
        activeCampaignsCount,
      })
      : computeMarketingKpis(dailyInsightsRes.items, { activeCampaignsCount });

    const prevAccPeriodRow = prevAccountPeriodRes.items[0] || null;
    const previousSummary = prevAccPeriodRow
      ? computeMarketingKpis([prevAccPeriodRow], {
        aggregatedReach: prevAccPeriodRow.reach,
        aggregatedFrequency: prevAccPeriodRow.frequency ?? null,
      })
      : computeMarketingKpis([]);

    const comparison = computePeriodComparison(summary, previousSummary);

    // Enrich each campaign with its period-aggregated metrics (deduplicated per-campaign reach!)
    const campMetricsMap = new Map();
    for (const row of campaignPeriodRes.items) {
      campMetricsMap.set(row.externalCampaignId, computeMarketingKpis([row], {
        aggregatedReach: row.reach,
        aggregatedFrequency: row.frequency ?? null,
      }));
    }
    const enrichedCampaigns = campaignsRes.items.map(c => ({
      ...c,
      metrics: campMetricsMap.get(c.externalCampaignId) || computeMarketingKpis([]),
    }));

    const dailySeries = buildDailySeries(dailyInsightsRes.items);
    const isEmpty = campaignsRes.items.length === 0 && dailyInsightsRes.items.length === 0 && !accPeriodRow;
    const dataState = isEmpty
      ? 'EMPTY'
      : (summary.spendMinor === 0 && summary.impressions === 0 ? 'ZERO_RESULTS' : 'HAS_DATA');

    this._lastSyncedAt = new Date().toISOString();

    return {
      mode: this.getMode(),
      projectId: TOZON_PLAZA_PROJECT_ID,
      projectName: 'ЖК TOZON PLAZA',
      connected: true,
      tokenStatus: tokenHealth.status,
      appId: tokenHealth.appId,
      businessId: this._config.businessId || null,
      grantedScopes: tokenHealth.grantedScopes,
      account: accRes.item,
      period: range,
      previousPeriod: prevRange,
      summary,
      previousSummary,
      comparison,
      dailySeries,
      campaigns: enrichedCampaigns,
      counts: {
        campaigns: campaignsRes.items.length,
        activeCampaigns: activeCampaignsCount,
        adSets: adSetsRes.items.length,
        ads: adsRes.items.length,
        insightRows: dailyInsightsRes.items.length,
      },
      dataState,
      isEmpty,
      lastSyncedAt: this._lastSyncedAt,
      rateLimit: dailyInsightsRes.rateLimit || accRes.rateLimit,
    };
  }

  async getCampaigns(user, { period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    const overview = await this.getOverview(user, { period, dateFrom, dateTo, accountId, forceRefresh });
    return {
      period: overview.period,
      currency: overview.account?.currency || 'USD',
      items: overview.campaigns,
      summary: overview.summary,
      rateLimit: overview.rateLimit,
    };
  }

  async getAdSets(user, { campaignId = null, period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const currency = accRes.item.currency;

    const [adSetsRes, periodRes] = await Promise.all([
      this._adapter.listAdSets(targetAccountId, { forceRefresh, currency, campaignId }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: range.since, dateTo: range.until, level: 'adset', currency, forceRefresh,
      }),
    ]);

    const metricsByAdSet = new Map();
    for (const r of periodRes.items) {
      if (r.externalAdSetId) {
        metricsByAdSet.set(r.externalAdSetId, computeMarketingKpis([r], { aggregatedReach: r.reach, aggregatedFrequency: r.frequency ?? null }));
      }
    }

    return {
      period: range,
      currency,
      items: adSetsRes.items.map(s => ({
        ...s,
        metrics: metricsByAdSet.get(s.externalAdSetId) || computeMarketingKpis([]),
      })),
      rateLimit: adSetsRes.rateLimit,
    };
  }

  async getAds(user, { campaignId = null, adSetId = null, period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const currency = accRes.item.currency;

    const [adsRes, periodRes] = await Promise.all([
      this._adapter.listAds(targetAccountId, { forceRefresh, campaignId, adSetId }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: range.since, dateTo: range.until, level: 'ad', currency, forceRefresh,
      }),
    ]);

    const metricsByAd = new Map();
    for (const r of periodRes.items) {
      if (r.externalAdId) {
        metricsByAd.set(r.externalAdId, computeMarketingKpis([r], { aggregatedReach: r.reach, aggregatedFrequency: r.frequency ?? null }));
      }
    }

    return {
      period: range,
      currency,
      items: adsRes.items.map(a => ({
        ...a,
        metrics: metricsByAd.get(a.externalAdId) || computeMarketingKpis([]),
      })),
      rateLimit: adsRes.rateLimit,
    };
  }

  async getInsights(user, { period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    this._assertUserAccess(user);
    const targetAccountId = this._resolveTargetAccountId(accountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const accRes = await this._adapter.getAdAccount(targetAccountId, { forceRefresh });
    const currency = accRes.item.currency;

    const [dailyRes, periodRes] = await Promise.all([
      this._adapter.getDailyInsights(targetAccountId, {
        period: range.period, dateFrom: range.since, dateTo: range.until, level: 'campaign', currency, forceRefresh,
      }),
      this._adapter.getPeriodInsights(targetAccountId, {
        period: 'custom', dateFrom: range.since, dateTo: range.until, level: 'account', currency, forceRefresh,
      }),
    ]);

    const accRow = periodRes.items[0] || null;
    const summary = accRow
      ? computeMarketingKpis([accRow], { aggregatedReach: accRow.reach, aggregatedFrequency: accRow.frequency ?? null })
      : computeMarketingKpis(dailyRes.items);

    return {
      period: range,
      currency,
      summary,
      dailySeries: buildDailySeries(dailyRes.items),
      items: dailyRes.items,
      rateLimit: dailyRes.rateLimit,
    };
  }

  async exportCampaignsExcel(user, { period = 'last_7d', dateFrom = null, dateTo = null, accountId = null, forceRefresh = false } = {}) {
    const overview = await this.getOverview(user, { period, dateFrom, dateTo, accountId, forceRefresh });
    const buffer = await buildCampaignsExcelBuffer({
      account: overview.account,
      mode: overview.mode,
      period: overview.period,
      summary: overview.summary,
      campaigns: overview.campaigns,
    });
    const filename = `tozon-marketing-campaigns-${overview.period.since}_${overview.period.until}.xlsx`;
    return { buffer, filename };
  }
}
