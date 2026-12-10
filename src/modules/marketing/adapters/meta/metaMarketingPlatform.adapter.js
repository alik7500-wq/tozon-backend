import { AdPlatformAdapter } from '../adPlatform.interface.js';
import {
  AdAccountSchema,
  AdSchema,
  AdSetSchema,
  CampaignSchema,
  DailyInsightSchema,
  TokenHealthSchema,
} from '../../contracts/marketing.contracts.js';
import {
  MarketingApiError,
  MarketingAuthError,
  MarketingNotImplementedError,
  MarketingPermissionError,
  classifyMetaGraphError,
  parseMetaRateLimitHeaders,
} from '../../errors/marketingErrors.js';
import { M01_REQUIRED_META_SCOPES } from './mockMetaPlatform.adapter.js';

const DEFAULT_GRAPH_BASE_URL = 'https://graph.facebook.com/v25.0';

const META_ACCOUNT_STATUS_MAP = Object.freeze({
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_REVIEW',
});

// Only explicit Meta lead conversion actions count as reliable leads for CPL.
const RELIABLE_LEAD_ACTION_TYPES = new Set([
  'lead',
  'onsite_conversion.lead_grouped',
  'offsite_conversion.fb_pixel_lead',
]);

// General advertising result actions (leads, messages, link clicks as fallback only when explicit results exist).
const RESULT_ACTION_TYPES = new Set([
  'lead',
  'onsite_conversion.lead_grouped',
  'offsite_conversion.fb_pixel_lead',
  'onsite_conversion.messaging_conversation_started_7d',
  'onsite_conversion.messaging_first_reply',
  'complete_registration',
  'purchase',
]);

function normalizeStatus(status) {
  const s = String(status || '').toUpperCase();
  if (['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED'].includes(s)) return s;
  return 'PAUSED';
}

function toMinor(value) {
  if (value === null || value === undefined || value === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

function toBudgetMinor(rawBudget) {
  if (rawBudget === null || rawBudget === undefined || rawBudget === '') return null;
  const num = Number(rawBudget);
  if (!Number.isFinite(num) || num < 0) return null;
  // Meta Graph API returns daily_budget / lifetime_budget already in account minor units (cents).
  return Math.round(num);
}

function extractReliableLeads(actions = []) {
  if (!Array.isArray(actions)) return 0;
  // Avoid double counting if both 'lead' and 'onsite_conversion.lead_grouped' are present.
  const leadAction = actions.find(a => a?.action_type === 'lead');
  if (leadAction && Number.isFinite(Number(leadAction.value))) {
    return Math.max(0, Math.round(Number(leadAction.value)));
  }
  let total = 0;
  for (const a of actions) {
    if (RELIABLE_LEAD_ACTION_TYPES.has(a?.action_type) && Number.isFinite(Number(a.value))) {
      total += Math.max(0, Math.round(Number(a.value)));
    }
  }
  return total;
}

function extractResultsCount(actions = [], reliableLeads = 0) {
  if (!Array.isArray(actions) || actions.length === 0) return reliableLeads;
  if (reliableLeads > 0) return reliableLeads;
  let total = 0;
  for (const a of actions) {
    if (RESULT_ACTION_TYPES.has(a?.action_type) && Number.isFinite(Number(a.value))) {
      total += Math.max(0, Math.round(Number(a.value)));
    }
  }
  return total;
}

/**
 * Formats a JS Date into YYYY-MM-DD in Asia/Dushanbe (UTC+5).
 */
export function formatDushanbeDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dushanbe',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const d = parts.find(p => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

export function resolveDushanbePeriod({ period = 'last_7d', dateFrom = null, dateTo = null, now = new Date() } = {}) {
  const isoPattern = /^\d{4}-\d{2}-\d{2}$/;
  if (period === 'custom' && isoPattern.test(String(dateFrom || '')) && isoPattern.test(String(dateTo || ''))) {
    return { since: dateFrom, until: dateTo, period: 'custom' };
  }
  const until = formatDushanbeDate(now);
  const untilDate = new Date(`${until}T00:00:00Z`);
  const subtractDays = (days) => {
    const dt = new Date(untilDate.getTime() - days * 86400000);
    return dt.toISOString().slice(0, 10);
  };

  if (period === 'today') return { since: until, until, period: 'today' };
  if (period === 'yesterday') {
    const yday = subtractDays(1);
    return { since: yday, until: yday, period: 'yesterday' };
  }
  if (period === 'last_14d') return { since: subtractDays(13), until, period: 'last_14d' };
  if (period === 'last_30d') return { since: subtractDays(29), until, period: 'last_30d' };
  if (period === 'this_month') return { since: `${until.slice(0, 8)}01`, until, period: 'this_month' };
  return { since: subtractDays(6), until, period: 'last_7d' };
}

/**
 * Computes the immediately preceding equal-length date range (Asia/Dushanbe YYYY-MM-DD).
 */
export function resolvePreviousPeriod({ since, until }) {
  const startMs = new Date(`${since}T00:00:00Z`).getTime();
  const endMs = new Date(`${until}T00:00:00Z`).getTime();
  const days = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
  const prevEnd = new Date(startMs - 86400000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86400000);
  return {
    since: prevStart.toISOString().slice(0, 10),
    until: prevEnd.toISOString().slice(0, 10),
    days,
  };
}

/**
 * Live Read-Only Meta Marketing API Adapter (M01).
 * - Strictly GET requests only.
 * - Strictly restricted to allowlisted Ad Account IDs (TOZON PLAZA).
 * - Never requires ads_management, business_management, or META_APP_SECRET.
 * - Never leaks access token in logs, errors, cache, or return values.
 */
export class MetaMarketingPlatformAdapter extends AdPlatformAdapter {
  constructor(options = {}) {
    super();
    this.isMock = false;
    this._accessToken = String(options.accessToken || '').trim();
    this._appId = String(options.appId || 'unknown').trim();
    this._graphBaseUrl = String(options.graphBaseUrl || DEFAULT_GRAPH_BASE_URL).replace(/\/$/, '');
    this._allowedAccountIds = new Set(
      (Array.isArray(options.allowedAccountIds) ? options.allowedAccountIds : [options.adAccountId])
        .map(id => String(id || '').trim())
        .filter(Boolean),
    );
    this._fetch = options.fetchFn || globalThis.fetch;
    this._sleep = options.sleepFn || ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    this._timeoutMs = Number(options.timeoutMs ?? 10000);
    this._maxRetries = Number(options.maxRetries ?? 2);
    this._retryBaseDelayMs = Number(options.retryBaseDelayMs ?? 300);
    this._maxPages = Number(options.maxPages ?? 10);
    this._cacheTtlMs = Number(options.cacheTtlMs ?? 60000);
    this._cache = new Map();
  }

  getPlatform() {
    return 'META';
  }

  getAllowedAccountIds() {
    return [...this._allowedAccountIds];
  }

  clearCache() {
    this._cache.clear();
  }

  _redact(text) {
    const str = String(text ?? '');
    if (!this._accessToken) return str;
    return str.replaceAll(this._accessToken, '[REDACTED_TOKEN]');
  }

  _assertConfigured() {
    if (!this._accessToken) {
      throw new MarketingAuthError('Meta Marketing access token is not configured');
    }
    if (this._allowedAccountIds.size === 0) {
      throw new MarketingPermissionError('No allowed Meta Ad Account is configured');
    }
  }

  _assertAccountAllowed(externalAccountId) {
    this._assertConfigured();
    const normalized = String(externalAccountId || '').trim();
    if (!this._allowedAccountIds.has(normalized)) {
      throw new MarketingPermissionError(
        `Access to Meta Ad Account "${normalized || 'unknown'}" is forbidden; only configured TOZON PLAZA account is allowed`,
        { code: 'MARKETING_ACCOUNT_NOT_ALLOWED', statusCode: 403 },
      );
    }
    return normalized;
  }

  _getCached(cacheKey, forceRefresh = false) {
    if (forceRefresh || this._cacheTtlMs <= 0) return null;
    const hit = this._cache.get(cacheKey);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this._cache.delete(cacheKey);
      return null;
    }
    return hit.value;
  }

  _setCached(cacheKey, value) {
    if (this._cacheTtlMs <= 0) return;
    this._cache.set(cacheKey, { value, expiresAt: Date.now() + this._cacheTtlMs });
  }

  async _graphGetUrl(fullUrl, method = 'GET') {
    if (String(method).toUpperCase() !== 'GET') {
      throw new MarketingNotImplementedError(`HTTP ${method}`);
    }
    this._assertConfigured();

    let lastError = null;
    for (let attempt = 0; attempt <= this._maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this._timeoutMs);
      try {
        const res = await this._fetch(fullUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this._accessToken}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);

        const rawText = await res.text();
        let body = null;
        try { body = JSON.parse(rawText); } catch { body = null; }

        const headersObj = {};
        if (res.headers && typeof res.headers.forEach === 'function') {
          res.headers.forEach((v, k) => { headersObj[String(k).toLowerCase()] = v; });
        } else if (res.headers && typeof res.headers === 'object') {
          for (const [k, v] of Object.entries(res.headers)) {
            headersObj[String(k).toLowerCase()] = v;
          }
        }
        const rateLimit = parseMetaRateLimitHeaders(headersObj);

        if (!res.ok || body?.error) {
          const err = classifyMetaGraphError({ httpStatus: res.status, metaError: body?.error || null });
          if (err.retryable && attempt < this._maxRetries) {
            lastError = err;
            await this._sleep(this._retryBaseDelayMs * (2 ** attempt));
            continue;
          }
          throw err;
        }

        return { body: body || {}, rateLimit };
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof MarketingApiError) {
          throw err;
        }
        const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
        const wrapped = new MarketingApiError(
          this._redact(isAbort ? 'Meta Graph API request timed out' : 'Meta Graph API network error'),
          {
            code: isAbort ? 'MARKETING_UPSTREAM_TIMEOUT' : 'MARKETING_NETWORK_ERROR',
            statusCode: isAbort ? 504 : 503,
            retryable: true,
          },
        );
        if (attempt < this._maxRetries) {
          lastError = wrapped;
          await this._sleep(this._retryBaseDelayMs * (2 ** attempt));
          continue;
        }
        throw wrapped;
      }
    }
    throw lastError || new MarketingApiError('Meta Graph API request failed');
  }

  async _graphGet(path, params = {}) {
    const url = new URL(`${this._graphBaseUrl}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) {
        url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
    }
    return this._graphGetUrl(url.toString(), 'GET');
  }

  async _graphGetPaginated(path, params = {}) {
    const items = [];
    let lastRateLimit = { adAccountUsagePct: null, insightsThrottlePct: null, maxUsagePct: null, shouldBackoff: false };
    let pagesFetched = 0;

    let res = await this._graphGet(path, params);
    while (res) {
      pagesFetched += 1;
      lastRateLimit = res.rateLimit || lastRateLimit;
      if (Array.isArray(res.body?.data)) {
        items.push(...res.body.data);
      }
      const nextUrl = res.body?.paging?.next;
      if (!nextUrl || pagesFetched >= this._maxPages) break;
      // Ensure pagination never jumps outside graph.facebook.com
      if (!String(nextUrl).startsWith('https://graph.facebook.com/')) break;
      res = await this._graphGetUrl(nextUrl, 'GET');
    }

    return { items, rateLimit: lastRateLimit, pagesFetched };
  }

  async checkTokenHealth({ forceRefresh = false } = {}) {
    const cacheKey = 'token_health';
    const cached = this._getCached(cacheKey, forceRefresh);
    if (cached) return cached;

    try {
      await this._graphGet('/me', { fields: 'id,name' });
      const permRes = await this._graphGet('/me/permissions');
      const grantedScopes = (Array.isArray(permRes.body?.data) ? permRes.body.data : [])
        .filter(p => p?.status === 'granted' && p?.permission)
        .map(p => String(p.permission));
      const missingRequiredScopes = M01_REQUIRED_META_SCOPES.filter(s => !grantedScopes.includes(s));
      const isValid = missingRequiredScopes.length === 0;

      const health = TokenHealthSchema.parse({
        platform: 'META',
        isValid,
        status: isValid ? 'ACTIVE' : 'ERROR',
        appId: this._appId,
        expiresAt: null, // System User token without META_APP_SECRET /debug_token inspection
        grantedScopes,
        missingRequiredScopes,
        checkedAt: new Date().toISOString(),
        isMock: false,
      });
      this._setCached(cacheKey, health);
      return health;
    } catch (err) {
      if (err instanceof MarketingAuthError) {
        return TokenHealthSchema.parse({
          platform: 'META',
          isValid: false,
          status: 'EXPIRED',
          appId: this._appId,
          expiresAt: null,
          grantedScopes: [],
          missingRequiredScopes: [...M01_REQUIRED_META_SCOPES],
          checkedAt: new Date().toISOString(),
          isMock: false,
        });
      }
      throw err;
    }
  }

  async getAdAccount(externalAccountId, { forceRefresh = false } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const cacheKey = `account:${accountId}`;
    const cached = this._getCached(cacheKey, forceRefresh);
    if (cached) return cached;

    const { body, rateLimit } = await this._graphGet(`/${accountId}`, {
      fields: 'id,account_id,name,account_status,currency,timezone_name,timezone_offset_hours_utc',
    });

    const item = AdAccountSchema.parse({
      externalAccountId: body.id || accountId,
      platform: 'META',
      organizationId: 1,
      name: body.name || accountId,
      currency: String(body.currency || 'USD').toUpperCase(),
      timezoneName: body.timezone_name || 'Asia/Dushanbe',
      accountStatus: META_ACCOUNT_STATUS_MAP[body.account_status] || 'UNKNOWN',
      isActive: body.account_status === 1,
    });

    const result = { item, rateLimit, isMock: false };
    this._setCached(cacheKey, result);
    return result;
  }

  async listAdAccounts({ forceRefresh = false } = {}) {
    this._assertConfigured();
    const items = [];
    let rateLimit = { adAccountUsagePct: null, insightsThrottlePct: null, maxUsagePct: null, shouldBackoff: false };
    for (const accountId of this._allowedAccountIds) {
      const res = await this.getAdAccount(accountId, { forceRefresh });
      items.push(res.item);
      rateLimit = res.rateLimit;
    }
    return { items, rateLimit, isMock: false };
  }

  async listCampaigns(externalAccountId, { forceRefresh = false, currency = 'USD' } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const cacheKey = `campaigns:${accountId}`;
    const cached = this._getCached(cacheKey, forceRefresh);
    if (cached) return cached;

    const { items: rawItems, rateLimit, pagesFetched } = await this._graphGetPaginated(`/${accountId}/campaigns`, {
      fields: 'id,name,status,effective_status,objective,special_ad_categories,daily_budget,lifetime_budget,start_time,stop_time',
      limit: 50,
    });

    const items = rawItems.map(c => CampaignSchema.parse({
      externalCampaignId: String(c.id),
      externalAccountId: accountId,
      platform: 'META',
      organizationId: 1,
      name: String(c.name || c.id),
      objective: String(c.objective || 'UNKNOWN'),
      specialAdCategories: Array.isArray(c.special_ad_categories) ? c.special_ad_categories : [],
      status: normalizeStatus(c.status),
      effectiveStatus: String(c.effective_status || c.status || 'UNKNOWN'),
      dailyBudgetMinor: toBudgetMinor(c.daily_budget),
      lifetimeBudgetMinor: toBudgetMinor(c.lifetime_budget),
      currency: String(currency || 'USD').toUpperCase(),
      startTime: c.start_time ? new Date(c.start_time).toISOString() : null,
      stopTime: c.stop_time ? new Date(c.stop_time).toISOString() : null,
    }));

    const result = { items, rateLimit, pagesFetched, isMock: false };
    this._setCached(cacheKey, result);
    return result;
  }

  async listAdSets(externalAccountId, { forceRefresh = false, currency = 'USD', campaignId = null } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const cacheKey = `adsets:${accountId}`;
    let cached = this._getCached(cacheKey, forceRefresh);
    if (!cached) {
      const { items: rawItems, rateLimit, pagesFetched } = await this._graphGetPaginated(`/${accountId}/adsets`, {
        fields: 'id,name,campaign_id,status,effective_status,optimization_goal,daily_budget',
        limit: 50,
      });

      const allItems = rawItems.map(s => AdSetSchema.parse({
        externalAdSetId: String(s.id),
        externalCampaignId: String(s.campaign_id),
        externalAccountId: accountId,
        platform: 'META',
        organizationId: 1,
        name: String(s.name || s.id),
        status: normalizeStatus(s.status),
        effectiveStatus: String(s.effective_status || s.status || 'UNKNOWN'),
        optimizationGoal: s.optimization_goal ? String(s.optimization_goal) : null,
        dailyBudgetMinor: toBudgetMinor(s.daily_budget),
        currency: String(currency || 'USD').toUpperCase(),
      }));

      cached = { items: allItems, rateLimit, pagesFetched, isMock: false };
      this._setCached(cacheKey, cached);
    }

    const items = campaignId
      ? cached.items.filter(s => s.externalCampaignId === String(campaignId))
      : cached.items;
    return { ...cached, items };
  }

  async listAds(externalAccountId, { forceRefresh = false, campaignId = null, adSetId = null } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const cacheKey = `ads:${accountId}`;
    let cached = this._getCached(cacheKey, forceRefresh);
    if (!cached) {
      const { items: rawItems, rateLimit, pagesFetched } = await this._graphGetPaginated(`/${accountId}/ads`, {
        fields: 'id,name,adset_id,campaign_id,status,effective_status',
        limit: 50,
      });

      const allItems = rawItems.map(a => AdSchema.parse({
        externalAdId: String(a.id),
        externalAdSetId: String(a.adset_id),
        externalCampaignId: String(a.campaign_id),
        externalAccountId: accountId,
        platform: 'META',
        organizationId: 1,
        name: String(a.name || a.id),
        status: normalizeStatus(a.status),
        effectiveStatus: String(a.effective_status || a.status || 'UNKNOWN'),
      }));

      cached = { items: allItems, rateLimit, pagesFetched, isMock: false };
      this._setCached(cacheKey, cached);
    }

    const items = cached.items.filter(a =>
      (!campaignId || a.externalCampaignId === String(campaignId))
      && (!adSetId || a.externalAdSetId === String(adSetId)),
    );
    return { ...cached, items };
  }

  async getDailyInsights(externalAccountId, { period = 'last_7d', dateFrom = null, dateTo = null, level = 'campaign', currency = 'USD', forceRefresh = false } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const cacheKey = `insights:${accountId}:${level}:${range.since}:${range.until}`;
    const cached = this._getCached(cacheKey, forceRefresh);
    if (cached) return cached;

    const { items: rawItems, rateLimit, pagesFetched } = await this._graphGetPaginated(`/${accountId}/insights`, {
      level,
      time_increment: 1,
      time_range: { since: range.since, until: range.until },
      fields: 'campaign_id,adset_id,ad_id,date_start,spend,impressions,reach,clicks,inline_link_clicks,actions',
      limit: 100,
    });

    const items = rawItems.map(r => {
      const reliableLeads = extractReliableLeads(r.actions);
      const resultsCount = extractResultsCount(r.actions, reliableLeads);
      return DailyInsightSchema.parse({
        externalAccountId: accountId,
        externalCampaignId: String(r.campaign_id || 'account'),
        externalAdSetId: r.adset_id ? String(r.adset_id) : null,
        externalAdId: r.ad_id ? String(r.ad_id) : null,
        grain: level === 'account' ? 'ACCOUNT' : level === 'ad' ? 'AD' : 'CAMPAIGN',
        metricDate: String(r.date_start || range.since),
        currency: String(currency || 'USD').toUpperCase(),
        spendMinor: toMinor(r.spend),
        impressions: Math.max(0, Math.round(Number(r.impressions || 0))),
        reach: Math.max(0, Math.round(Number(r.reach || 0))),
        clicks: Math.max(0, Math.round(Number(r.clicks || 0))),
        inlineLinkClicks: Math.max(0, Math.round(Number(r.inline_link_clicks || 0))),
        platformLeads: reliableLeads,
        resultsCount,
      });
    });

    const result = { items, range, rateLimit, pagesFetched, isMock: false };
    this._setCached(cacheKey, result);
    return result;
  }

  /**
   * Fetches Meta period-aggregated insights WITHOUT time_increment so Meta returns
   * true deduplicated reach and frequency for the entire period (never summed across days).
   */
  async getPeriodInsights(externalAccountId, { period = 'last_7d', dateFrom = null, dateTo = null, level = 'account', currency = 'USD', forceRefresh = false } = {}) {
    const accountId = this._assertAccountAllowed(externalAccountId);
    const range = resolveDushanbePeriod({ period, dateFrom, dateTo });
    const cacheKey = `period_insights:${accountId}:${level}:${range.since}:${range.until}`;
    const cached = this._getCached(cacheKey, forceRefresh);
    if (cached) return cached;

    const { items: rawItems, rateLimit, pagesFetched } = await this._graphGetPaginated(`/${accountId}/insights`, {
      level,
      time_range: { since: range.since, until: range.until },
      fields: 'campaign_id,adset_id,ad_id,date_start,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions',
      limit: 100,
    });

    const grainMap = { account: 'ACCOUNT', campaign: 'CAMPAIGN', adset: 'ADSET', ad: 'AD' };
    const items = rawItems.map(r => {
      const reliableLeads = extractReliableLeads(r.actions);
      const resultsCount = extractResultsCount(r.actions, reliableLeads);
      const freq = r.frequency !== undefined && r.frequency !== null && Number.isFinite(Number(r.frequency))
        ? Number(Number(r.frequency).toFixed(2))
        : null;
      return DailyInsightSchema.parse({
        externalAccountId: accountId,
        externalCampaignId: String(r.campaign_id || 'account'),
        externalAdSetId: r.adset_id ? String(r.adset_id) : null,
        externalAdId: r.ad_id ? String(r.ad_id) : null,
        grain: grainMap[level] || 'ACCOUNT',
        metricDate: String(r.date_start || range.since),
        currency: String(currency || 'USD').toUpperCase(),
        spendMinor: toMinor(r.spend),
        impressions: Math.max(0, Math.round(Number(r.impressions || 0))),
        reach: Math.max(0, Math.round(Number(r.reach || 0))),
        frequency: freq,
        clicks: Math.max(0, Math.round(Number(r.clicks || 0))),
        inlineLinkClicks: Math.max(0, Math.round(Number(r.inline_link_clicks || 0))),
        platformLeads: reliableLeads,
        resultsCount,
      });
    });

    const result = { items, range, rateLimit, pagesFetched, isMock: false };
    this._setCached(cacheKey, result);
    return result;
  }

  async listPages() {
    // M01 uses ads_read only; pages_show_list is deferred to M03 Lead Ads.
    return { items: [], rateLimit: { adAccountUsagePct: null, insightsThrottlePct: null, maxUsagePct: null, shouldBackoff: false }, isMock: false };
  }
}
