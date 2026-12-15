import { LeadAdsProvider } from './leadAdsProvider.interface.js';
import { MarketingApiError } from '../errors/marketingErrors.js';
import {
  assertLiveLeadAdsAllowed,
  assertLiveWindowActive,
  resolveLeadAdsConfig,
  scrubSecretsAndPii,
} from './leadAds.config.js';

/**
 * Classifies Meta Graph API errors into canonical M04.2A §11 error codes,
 * strictly separating retryable transient errors from permanent auth/permission errors.
 */
export function classifyMetaLeadError({ status = 500, body = null, rawMessage = '', retryAfterHeader = null, knownSecrets = [] }) {
  const errObj = body?.error || {};
  const code = Number(errObj.code || 0);
  const subcode = Number(errObj.error_subcode || 0);
  const msg = String(errObj.message || rawMessage || '').trim();
  const msgLower = msg.toLowerCase();
  const retryAfterSeconds = retryAfterHeader && /^\d+$/.test(String(retryAfterHeader).trim())
    ? Number(retryAfterHeader)
    : null;

  const metaDiagnostics = Object.freeze({
    httpStatus: Number(status || 500),
    metaCode: code || null,
    metaSubcode: subcode || null,
    metaType: errObj.type ? String(errObj.type) : null,
    fbtraceId: errObj.fbtrace_id ? String(errObj.fbtrace_id) : null,
    responseKeys: body && typeof body === 'object' ? Object.keys(body).slice(0, 10) : [],
    safeErrorSummary: msg ? scrubSecretsAndPii(msg, knownSecrets).slice(0, 240) : null,
  });

  const attachDiag = (apiErr) => {
    apiErr.metaDiagnostics = metaDiagnostics;
    return apiErr;
  };

  // Page Access Token required (code 210 — e.g. SYSTEM_USER token sent directly to page-only endpoint)
  if (code === 210 || msgLower.includes('page access token is required')) {
    return attachDiag(new MarketingApiError('Для данного endpoint Meta требуется Page Access Token (PAGE_TOKEN_REQUIRED)', {
      code: 'PAGE_TOKEN_REQUIRED',
      statusCode: 403,
      retryable: false,
      metaCode: code || 210,
    }));
  }

  // Token expired vs invalid token (code 190)
  if (code === 190) {
    if (subcode === 463 || subcode === 467 || msgLower.includes('expired')) {
      return attachDiag(new MarketingApiError('Срок действия токена Meta Lead Ads истёк (TOKEN_EXPIRED)', {
        code: 'TOKEN_EXPIRED',
        statusCode: 401,
        retryable: false,
        metaCode: code,
      }));
    }
    return attachDiag(new MarketingApiError('Недействительный токен Meta Lead Ads (INVALID_TOKEN)', {
      code: 'INVALID_TOKEN',
      statusCode: 401,
      retryable: false,
      metaCode: code,
    }));
  }

  // Rate limits (HTTP 429 or Meta codes 4, 17, 32, 613)
  if (status === 429 || [4, 17, 32, 613].includes(code)) {
    return attachDiag(new MarketingApiError('Превышен лимит запросов Meta Graph API (RATE_LIMIT)', {
      code: 'RATE_LIMIT',
      statusCode: 429,
      retryable: true,
      metaCode: code || 429,
      retryAfterSeconds: retryAfterSeconds ?? 60,
    }));
  }

  // Leads Access Manager / leads_retrieval denial
  if (
    msgLower.includes('lead access')
    || msgLower.includes('leads access')
    || msgLower.includes('leads_retrieval')
    || msgLower.includes('crm access has been revoked')
  ) {
    return attachDiag(new MarketingApiError('Доступ к лидам отклонён в Meta Leads Access Manager (LEADS_ACCESS_DENIED)', {
      code: 'LEADS_ACCESS_DENIED',
      statusCode: 403,
      retryable: false,
      metaCode: code || 200,
    }));
  }

  // Page access denied
  if (
    code === 283
    || ((code === 10 || code === 200) && (msgLower.includes('page') || msgLower.includes('pages_')))
  ) {
    return attachDiag(new MarketingApiError('Отсутствует доступ к Facebook Page (PAGE_ACCESS_DENIED)', {
      code: 'PAGE_ACCESS_DENIED',
      statusCode: 403,
      retryable: false,
      metaCode: code,
    }));
  }

  // General permission denied
  if (status === 403 || [10, 200, 294].includes(code)) {
    return attachDiag(new MarketingApiError('Недостаточно разрешений Meta API (PERMISSION_DENIED)', {
      code: 'PERMISSION_DENIED',
      statusCode: 403,
      retryable: false,
      metaCode: code || 403,
    }));
  }

  // Lead not found (code 100 / 803 or HTTP 404)
  if (status === 404 || code === 100 || code === 803) {
    return attachDiag(new MarketingApiError('Рекламная заявка или объект Meta не найден (LEAD_NOT_FOUND)', {
      code: 'LEAD_NOT_FOUND',
      statusCode: 404,
      retryable: false,
      metaCode: code || 404,
    }));
  }

  // Server unavailable (5xx)
  if (status >= 500) {
    return attachDiag(new MarketingApiError('Meta Graph API временно недоступен (PROVIDER_UNAVAILABLE)', {
      code: 'PROVIDER_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
      metaCode: code || status,
    }));
  }

  return attachDiag(new MarketingApiError('Некорректный ответ Meta Graph API (INVALID_RESPONSE)', {
    code: 'INVALID_RESPONSE',
    statusCode: 502,
    retryable: false,
    metaCode: code || status,
  }));
}

/**
 * Live Meta Lead Ads Read-Only Adapter (M04.2A §4–§6, §11–§12).
 * - Strictly GET-only (NEVER writes to Meta or modifies campaigns).
 * - Fail-closed unless MARKETING_LEAD_ADS_ENABLED=true AND MARKETING_LEAD_ADS_PROVIDER=live.
 * - Uses separate Page Access Token for Lead Ads and optional existing ads_read token for ad metadata.
 * - NEVER requests ads_management and NEVER invents missing campaign/platform metadata.
 */
export class LiveMetaLeadAdsProvider extends LeadAdsProvider {
  constructor({
    config = null,
    pageAccessToken = '',
    adsReadToken = '',
    baseUrl = 'https://graph.facebook.com',
    apiVersion = null,
    timeoutMs = 15000,
    fetchImpl = globalThis.fetch,
  } = {}) {
    super();
    this._config = config || resolveLeadAdsConfig();
    this._pageAccessToken = String(pageAccessToken || '').trim();
    this._resolvedPageAccessToken = '';
    this._adsReadToken = String(adsReadToken || '').trim();
    this._baseUrl = String(baseUrl || 'https://graph.facebook.com').replace(/\/+$/, '');
    this._apiVersion = String(apiVersion || this._config.apiVersion || 'v21.0').trim();
    this._timeoutMs = Math.max(500, Number(timeoutMs || 15000));
    this._fetch = fetchImpl;
  }

  getProviderId() {
    return 'LIVE_META_LEAD_ADS_PROVIDER';
  }

  isMock() {
    return false;
  }

  _knownSecrets() {
    return [
      this._pageAccessToken,
      this._resolvedPageAccessToken,
      this._adsReadToken,
      this._config.appSecret,
      this._config.verifyToken,
    ].filter(Boolean);
  }

  _effectivePageToken() {
    return this._resolvedPageAccessToken || this._pageAccessToken;
  }

  async _getJson(pathAndQuery, { token, allowMissingTokenCode = 'INVALID_TOKEN' }) {
    assertLiveLeadAdsAllowed(this._config);
    if (!token) {
      throw new MarketingApiError('Отсутствует токен авторизации Meta Lead Ads', {
        code: allowMissingTokenCode,
        statusCode: 401,
        retryable: false,
      });
    }

    const url = `${this._baseUrl}/${this._apiVersion}/${pathAndQuery.replace(/^\/+/, '')}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this._timeoutMs);

    try {
      // Strictly GET-only — write methods are architecturally impossible in this adapter
      const res = await this._fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      const retryAfter = res.headers?.get?.('retry-after') || null;
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        if (!res.ok) {
          throw classifyMetaLeadError({
            status: res.status,
            rawMessage: text,
            retryAfterHeader: retryAfter,
            knownSecrets: this._knownSecrets(),
          });
        }
        const parseErr = new MarketingApiError('Meta Graph API вернул некорректный JSON (INVALID_RESPONSE)', {
          code: 'INVALID_RESPONSE',
          statusCode: 502,
          retryable: false,
        });
        parseErr.metaDiagnostics = Object.freeze({
          httpStatus: Number(res.status || 502),
          metaCode: null,
          metaSubcode: null,
          metaType: 'NON_JSON_BODY',
          fbtraceId: null,
          responseKeys: [],
          safeErrorSummary: `Non-JSON response (${text.length} bytes)`,
        });
        throw parseErr;
      }

      if (!res.ok || json?.error) {
        throw classifyMetaLeadError({
          status: res.status || 500,
          body: json,
          retryAfterHeader: retryAfter,
          knownSecrets: this._knownSecrets(),
        });
      }
      return json;
    } catch (err) {
      if (err instanceof MarketingApiError) throw err;
      const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
      if (isAbort) {
        throw new MarketingApiError(`Тайм-аут запроса к Meta Graph API (${this._timeoutMs} мс) (NETWORK_TIMEOUT)`, {
          code: 'NETWORK_TIMEOUT',
          statusCode: 504,
          retryable: true,
        });
      }
      throw new MarketingApiError(
        `Сетевая ошибка Meta Graph API (PROVIDER_UNAVAILABLE): ${scrubSecretsAndPii(err?.message, this._knownSecrets())}`,
        { code: 'PROVIDER_UNAVAILABLE', statusCode: 503, retryable: true },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * GET /{leadgen_id} — never invents missing platform, campaign, or organic flags (§5).
   */
  async getLeadById({ leadgenId, pageId = null }) {
    assertLiveWindowActive(this._config);
    const fields = 'id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data';
    const path = `${encodeURIComponent(leadgenId)}?fields=${encodeURIComponent(fields)}`;
    let data;
    try {
      data = await this._getJson(path, { token: this._effectivePageToken() });
    } catch (err) {
      if (pageId && !this._resolvedPageAccessToken && (err?.code === 'PAGE_TOKEN_REQUIRED' || err?.code === 'AUTH_PERMISSION_MISSING')) {
        const exch = await this.resolvePageAccessToken({ pageId });
        if (exch?.resolved) {
          data = await this._getJson(path, { token: this._effectivePageToken() });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    if (!data || !data.id) {
      throw new MarketingApiError('Ответ Meta не содержит обязательного поля id (INVALID_RESPONSE)', {
        code: 'INVALID_RESPONSE',
        statusCode: 502,
        retryable: false,
      });
    }

    // Never guess Facebook vs Instagram from campaign name — only trust explicit platform field
    const rawPlatform = String(data.platform || '').trim().toLowerCase();
    const platform = rawPlatform === 'fb' || rawPlatform === 'facebook'
      ? 'fb'
      : (rawPlatform === 'ig' || rawPlatform === 'instagram' ? 'ig' : 'UNKNOWN');

    return {
      externalLeadId: String(data.id),
      createdTime: data.created_time || null,
      pageId: pageId ? String(pageId) : null,
      formId: data.form_id ? String(data.form_id) : null,
      adId: data.ad_id ? String(data.ad_id) : null,
      adName: data.ad_name || null,
      adsetId: data.adset_id ? String(data.adset_id) : null,
      adsetName: data.adset_name || null,
      campaignId: data.campaign_id ? String(data.campaign_id) : null,
      campaignName: data.campaign_name || null,
      platform,
      isOrganic: typeof data.is_organic === 'boolean' ? data.is_organic : null,
      fieldData: Array.isArray(data.field_data) ? data.field_data : [],
    };
  }

  /**
   * GET /{ad_id} via existing read-only ads_read token (never requests ads_management).
   * Returns { available: false, errorCode: 'METADATA_UNAVAILABLE' } on soft failure so lead is never lost (§6).
   */
  async getAdMetadata({ adId }) {
    if (!adId) return { available: false, errorCode: 'METADATA_UNAVAILABLE' };
    const token = this._adsReadToken || this._pageAccessToken;
    if (!token) return { available: false, errorCode: 'METADATA_UNAVAILABLE' };
    try {
      const fields = 'id,name,account_id,adset_id,campaign_id,adset{id,name},campaign{id,name}';
      const data = await this._getJson(`${encodeURIComponent(adId)}?fields=${encodeURIComponent(fields)}`, { token });
      return {
        available: true,
        adId: String(data.id || adId),
        adName: data.name || null,
        adAccountId: data.account_id ? `act_${String(data.account_id).replace(/^act_/, '')}` : null,
        adsetId: data.adset_id || data.adset?.id || null,
        adsetName: data.adset?.name || null,
        campaignId: data.campaign_id || data.campaign?.id || null,
        campaignName: data.campaign?.name || null,
      };
    } catch (err) {
      return {
        available: false,
        errorCode: 'METADATA_UNAVAILABLE',
        causeCode: err?.code || 'UNKNOWN',
      };
    }
  }

  /**
   * GET /{form_id} — fetches Instant Form metadata (name, status, questions).
   */
  async getFormMetadata({ formId }) {
    const fields = 'id,name,status,locale,questions';
    const data = await this._getJson(`${encodeURIComponent(formId)}?fields=${encodeURIComponent(fields)}`, {
      token: this._pageAccessToken,
    });
    return {
      formId: String(data.id || formId),
      name: data.name || null,
      status: data.status || 'UNKNOWN',
      locale: data.locale || null,
      questions: Array.isArray(data.questions) ? data.questions : [],
    };
  }

  /**
   * GET /{form_id}/leads with cursor pagination for Recovery Sync (§10).
   */
  async getFormLeads({ formId, sinceIso = null, cursor = null, limit = 100 }) {
    const fields = 'id,created_time,ad_id,adset_id,campaign_id,form_id,is_organic,platform,field_data';
    const params = new URLSearchParams({
      fields,
      limit: String(Math.max(1, Math.min(200, Number(limit || 100)))),
    });
    if (cursor) params.set('after', String(cursor));
    if (sinceIso) {
      const unixSec = Math.floor(Date.parse(sinceIso) / 1000);
      if (Number.isFinite(unixSec) && unixSec > 0) {
        params.set('filtering', JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: unixSec }]));
      }
    }

    const res = await this._getJson(`${encodeURIComponent(formId)}/leads?${params.toString()}`, {
      token: this._effectivePageToken(),
    });
    const rows = Array.isArray(res?.data) ? res.data : [];
    const nextCursor = res?.paging?.cursors?.after && res?.paging?.next ? String(res.paging.cursors.after) : null;

    return {
      data: rows.map(d => ({
        externalLeadId: String(d.id),
        createdTime: d.created_time || null,
        formId: d.form_id ? String(d.form_id) : String(formId),
        adId: d.ad_id ? String(d.ad_id) : null,
        adsetId: d.adset_id ? String(d.adset_id) : null,
        campaignId: d.campaign_id ? String(d.campaign_id) : null,
        platform: ['fb', 'facebook'].includes(String(d.platform || '').toLowerCase())
          ? 'fb'
          : (['ig', 'instagram'].includes(String(d.platform || '').toLowerCase()) ? 'ig' : 'UNKNOWN'),
        isOrganic: typeof d.is_organic === 'boolean' ? d.is_organic : null,
        fieldData: Array.isArray(d.field_data) ? d.field_data : [],
      })),
      nextCursor,
      hasMore: Boolean(nextCursor),
    };
  }

  async listFormLeads(params) {
    const res = await this.getFormLeads(params);
    return res.data;
  }

  /**
   * Validates Page token access without retrieving any personal lead data (§4, §17).
   */
  async validateConnection({ pageId }) {
    const data = await this._getJson(`${encodeURIComponent(pageId)}?fields=id,name`, {
      token: this._pageAccessToken,
    });
    return {
      connected: Boolean(data?.id),
      isMock: false,
      pageId: String(data.id),
      pageName: data.name || null,
    };
  }

  /**
   * M04.4C C1 (read-only): exchanges a SYSTEM_USER token into a Page Access Token in memory
   * using supported Meta Graph API GET endpoints:
   *   1) GET /{page_id}?fields=id,name,access_token
   *   2) Fallback: GET /me/accounts?fields=id,name,access_token&limit=100
   * NEVER logs, persists, or returns the raw Page Access Token in diagnostic output.
   */
  async resolvePageAccessToken({ pageId }) {
    const pid = String(pageId || '').trim();
    if (!pid) {
      throw new MarketingApiError('Не указан pageId для получения Page Access Token', {
        code: 'PAGE_ID_REQUIRED',
        statusCode: 400,
        retryable: false,
      });
    }

    // Attempt 1: direct Page node lookup (standard for System User tokens assigned to the Page)
    let directError = null;
    try {
      const data = await this._getJson(`${encodeURIComponent(pid)}?fields=id,name,access_token`, {
        token: this._pageAccessToken,
      });
      if (data?.access_token) {
        this._resolvedPageAccessToken = String(data.access_token).trim();
        return {
          resolved: true,
          tokenSource: 'PAGE_NODE_EXCHANGE',
          pageId: String(data.id || pid),
          pageName: data.name || null,
        };
      }
    } catch (err) {
      directError = err;
    }

    // Attempt 2: /me/accounts lookup (supported fallback for System User & User tokens)
    const accountsRes = await this._getJson('me/accounts?fields=id,name,access_token&limit=100', {
      token: this._pageAccessToken,
    });
    const pages = Array.isArray(accountsRes?.data) ? accountsRes.data : [];
    const matched = pages.find(p => String(p?.id) === pid);
    if (matched?.access_token) {
      this._resolvedPageAccessToken = String(matched.access_token).trim();
      return {
        resolved: true,
        tokenSource: 'ME_ACCOUNTS_EXCHANGE',
        pageId: String(matched.id),
        pageName: matched.name || null,
      };
    }

    if (directError) throw directError;

    return {
      resolved: false,
      tokenSource: 'NOT_FOUND_IN_ACCOUNTS',
      pageId: pid,
      pageName: matched?.name || null,
      visiblePageCount: pages.length,
    };
  }

  /**
   * M04.4C Phase C1 (read-only): lists Lead Ads Instant Forms on a Page without fetching buyer PII.
   */
  async listPageLeadForms({ pageId, limit = 10 }) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit || 10)));
    const fields = 'id,name,status,locale,created_time,privacy_policy_url,questions';
    const res = await this._getJson(
      `${encodeURIComponent(pageId)}/leadgen_forms?fields=${encodeURIComponent(fields)}&limit=${safeLimit}`,
      { token: this._effectivePageToken() },
    );
    const rows = Array.isArray(res?.data) ? res.data : [];
    return rows.map(f => ({
      formId: String(f.id),
      name: f.name || null,
      status: f.status || null,
      locale: f.locale || null,
      createdTime: f.created_time || null,
      privacyPolicyUrl: f.privacy_policy_url || null,
      questions: Array.isArray(f.questions)
        ? f.questions.map(q => ({
          key: q?.key || null,
          type: q?.type || null,
          label: q?.label || null,
        }))
        : [],
    }));
  }

  /**
   * M04.4C Phase C1 (read-only): checks whether the target Meta App is subscribed to `leadgen` on the Page.
   * NEVER mutates subscriptions.
   */
  async checkLeadgenSubscription({ pageId, appId = '1693612795557994' }) {
    const res = await this._getJson(
      `${encodeURIComponent(pageId)}/subscribed_apps`,
      { token: this._effectivePageToken() },
    );
    const apps = Array.isArray(res?.data) ? res.data : [];
    const target = apps.find(a => String(a?.id) === String(appId));
    const fields = Array.isArray(target?.subscribed_fields) ? target.subscribed_fields : [];
    return {
      pageId: String(pageId),
      appId: String(appId),
      appSubscribed: Boolean(target),
      leadgenSubscribed: fields.includes('leadgen'),
      subscribedFields: fields,
    };
  }

  /**
   * M04.4C Phase C1 (read-only): inspects Page Access Token validity, expiry, type & scopes via /debug_token.
   * NEVER logs or returns raw tokens or appSecret.
   */
  async inspectTokenScopes({ appId, appSecret }) {
    if (!appId || !appSecret) {
      throw new MarketingApiError('Для debug_token требуются appId и appSecret', {
        code: 'META_DEBUG_TOKEN_CONFIG_MISSING',
        statusCode: 400,
        retryable: false,
      });
    }
    const appAccessToken = `${String(appId).trim()}|${String(appSecret).trim()}`;
    const res = await this._getJson(
      `debug_token?input_token=${encodeURIComponent(this._pageAccessToken)}`,
      { token: appAccessToken },
    );
    const d = res?.data || {};
    const scopes = Array.isArray(d.scopes) ? d.scopes.map(String) : [];
    return {
      isValid: Boolean(d.is_valid),
      type: d.type || null,
      appId: d.app_id ? String(d.app_id) : null,
      expiresAtIso: Number(d.expires_at) > 0 ? new Date(Number(d.expires_at) * 1000).toISOString() : null,
      neverExpires: Number(d.expires_at) === 0,
      dataAccessExpiresAtIso: Number(d.data_access_expires_at) > 0
        ? new Date(Number(d.data_access_expires_at) * 1000).toISOString()
        : null,
      scopes,
      policyEval: evaluateMetaPermissionScopes(scopes),
    };
  }
}

export const META_LEAD_ADS_PERMISSION_POLICY = Object.freeze({
  mandatory: Object.freeze([
    'leads_retrieval',
    'pages_manage_ads',
    'pages_manage_metadata',
    'pages_read_engagement',
    'pages_show_list',
  ]),
  optionalSeparateToken: Object.freeze(['ads_read']),
  forbidden: Object.freeze(['ads_management', 'business_management']),
});

/**
 * Evaluates granted Meta token scopes against M04.4C least-privilege policy.
 */
export function evaluateMetaPermissionScopes(grantedScopes = []) {
  const grantedSet = new Set((Array.isArray(grantedScopes) ? grantedScopes : []).map(s => String(s).trim().toLowerCase()));
  const missingMandatory = META_LEAD_ADS_PERMISSION_POLICY.mandatory.filter(s => !grantedSet.has(s));
  const grantedMandatory = META_LEAD_ADS_PERMISSION_POLICY.mandatory.filter(s => grantedSet.has(s));
  const presentForbidden = META_LEAD_ADS_PERMISSION_POLICY.forbidden.filter(s => grantedSet.has(s));
  return {
    ready: missingMandatory.length === 0 && presentForbidden.length === 0,
    grantedMandatory,
    missingMandatory,
    presentForbidden,
  };
}
