export class MarketingApiError extends Error {
  constructor(message, { code = 'MARKETING_API_ERROR', statusCode = 502, retryable = false, metaCode = null, retryAfterSeconds = null, details = null } = {}) {
    super(message);
    this.name = 'MarketingApiError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.metaCode = metaCode;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

export class MarketingAuthError extends MarketingApiError {
  constructor(message = 'Meta access token is invalid or expired', options = {}) {
    super(message, {
      code: 'MARKETING_TOKEN_EXPIRED',
      statusCode: 401,
      retryable: false,
      ...options,
    });
    this.name = 'MarketingAuthError';
  }
}

export class MarketingPermissionError extends MarketingApiError {
  constructor(message = 'Missing required Meta API permission', options = {}) {
    super(message, {
      code: 'MARKETING_PERMISSION_DENIED',
      statusCode: 403,
      retryable: false,
      ...options,
    });
    this.name = 'MarketingPermissionError';
  }
}

export class MarketingRateLimitError extends MarketingApiError {
  constructor(message = 'Meta API rate limit reached', options = {}) {
    super(message, {
      code: 'MARKETING_RATE_LIMITED',
      statusCode: 429,
      retryable: true,
      retryAfterSeconds: options.retryAfterSeconds ?? 300,
      ...options,
    });
    this.name = 'MarketingRateLimitError';
  }
}

export class MarketingNotImplementedError extends MarketingApiError {
  constructor(operation) {
    super(`Operation "${operation}" is not enabled in M01 read-only stage`, {
      code: 'MARKETING_WRITE_DISABLED_IN_M01',
      statusCode: 501,
      retryable: false,
    });
    this.name = 'MarketingNotImplementedError';
  }
}

/**
 * Safely parse Meta Graph API rate-limit headers without throwing on malformed JSON.
 */
export function parseMetaRateLimitHeaders(headers = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers || {})) {
    normalized[String(k).toLowerCase()] = v;
  }

  let adAccountUsagePct = null;
  if (normalized['x-ad-account-usage']) {
    try {
      const parsed = JSON.parse(normalized['x-ad-account-usage']);
      if (typeof parsed.acc_id_util_pct === 'number') {
        adAccountUsagePct = Math.min(100, Math.max(0, Math.round(parsed.acc_id_util_pct)));
      }
    } catch {
      adAccountUsagePct = null;
    }
  }

  let insightsThrottlePct = null;
  if (normalized['x-fb-ads-insights-throttle']) {
    try {
      const parsed = JSON.parse(normalized['x-fb-ads-insights-throttle']);
      const candidates = [parsed.app_id_util_pct, parsed.acc_id_util_pct].filter(n => typeof n === 'number');
      if (candidates.length > 0) {
        insightsThrottlePct = Math.min(100, Math.max(0, Math.round(Math.max(...candidates))));
      }
    } catch {
      insightsThrottlePct = null;
    }
  }

  const maxUsagePct = [adAccountUsagePct, insightsThrottlePct].filter(n => n !== null).reduce((a, b) => Math.max(a, b), 0);

  return {
    adAccountUsagePct,
    insightsThrottlePct,
    maxUsagePct: adAccountUsagePct === null && insightsThrottlePct === null ? null : maxUsagePct,
    shouldBackoff: maxUsagePct >= 75,
  };
}

/**
 * Map Meta Graph API error payloads into deterministic domain errors.
 * Never includes raw tokens or secrets in the resulting message.
 */
export function classifyMetaGraphError({ httpStatus = 500, metaError = null } = {}) {
  const code = metaError?.code ?? null;
  const subcode = metaError?.error_subcode ?? null;

  if (httpStatus === 429 || code === 17 || code === 613 || code === 80004 || code === 4) {
    return new MarketingRateLimitError('Meta Marketing API rate limit exceeded; retry after backoff', {
      metaCode: code,
      retryAfterSeconds: 300,
    });
  }

  if (httpStatus === 401 || code === 190) {
    return new MarketingAuthError('Meta access token is invalid, expired, or revoked (reconnect required)', {
      metaCode: code,
      retryable: false,
    });
  }

  if (httpStatus === 403 || code === 10 || code === 200 || code === 294) {
    return new MarketingPermissionError('Insufficient Meta API permissions for requested advertising asset', {
      metaCode: code,
    });
  }

  if (httpStatus >= 500 || code === 1 || code === 2) {
    return new MarketingApiError('Transient Meta Graph API upstream error', {
      code: 'MARKETING_UPSTREAM_TRANSIENT',
      statusCode: 503,
      retryable: true,
      metaCode: code ?? subcode,
    });
  }

  return new MarketingApiError('Meta Graph API request failed', {
    code: 'MARKETING_API_REQUEST_FAILED',
    statusCode: httpStatus >= 400 && httpStatus < 500 ? httpStatus : 502,
    retryable: false,
    metaCode: code,
  });
}
