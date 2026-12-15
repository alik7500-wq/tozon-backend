import { MarketingApiError } from '../errors/marketingErrors.js';

/**
 * M04.1 Lead Ads Feature Flags & Configuration (fail-closed by default).
 * All real Meta Lead Ads integrations stay OFF until explicitly enabled in Sandbox/Live.
 */
export function resolveLeadAdsConfig(env = process.env) {
  const enabled = String(env.MARKETING_LEAD_ADS_ENABLED || 'false').trim().toLowerCase() === 'true';
  const providerRaw = String(env.MARKETING_LEAD_ADS_PROVIDER || 'mock').trim().toLowerCase();
  const provider = providerRaw === 'live' ? 'live' : 'mock';
  const webhookEnabled = String(env.MARKETING_LEAD_ADS_WEBHOOK_ENABLED || 'false').trim().toLowerCase() === 'true';
  const workerEnabled = String(env.MARKETING_LEAD_ADS_WORKER_ENABLED || 'false').trim().toLowerCase() === 'true';
  const recoveryEnabled = String(env.MARKETING_LEAD_ADS_RECOVERY_ENABLED || 'false').trim().toLowerCase() === 'true';

  const appSecret = String(env.META_LEAD_ADS_APP_SECRET || '').trim();
  const verifyToken = String(env.META_LEAD_ADS_VERIFY_TOKEN || '').trim();
  const rawApiVersion = String(env.META_API_VERSION || 'v23.0').trim();
  const apiVersion = /^v\d+\.\d+$/.test(rawApiVersion) ? rawApiVersion : 'v23.0';

  const maxAttempts = Math.max(1, Math.min(20, Number(env.MARKETING_LEAD_ADS_MAX_ATTEMPTS || 5)));
  const leaseSeconds = Math.max(10, Math.min(600, Number(env.MARKETING_LEAD_ADS_LEASE_SECONDS || 60)));
  const maxBodyBytes = Math.max(1024, Math.min(1024 * 1024, Number(env.MARKETING_LEAD_ADS_MAX_BODY_BYTES || 262144)));
  const liveExpiresAtRaw = String(env.MARKETING_LEAD_ADS_LIVE_EXPIRES_AT || '').trim();

  const sandboxDatabaseUrl = String(env.MARKETING_SANDBOX_DATABASE_URL || '').trim();
  const storageModeRaw = String(env.MARKETING_LEAD_ADS_STORAGE_MODE || '').trim().toLowerCase();
  const storageMode = storageModeRaw
    ? (storageModeRaw === 'postgres' ? 'postgres' : 'memory')
    : (sandboxDatabaseUrl ? 'postgres' : 'memory');

  const parseCsvIds = (raw) => Object.freeze(
    String(raw || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );
  const allowedPageIds = parseCsvIds(env.MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS);
  const allowedFormIds = parseCsvIds(env.MARKETING_LEAD_ADS_ALLOWED_FORM_IDS);

  return Object.freeze({
    enabled,
    provider,
    webhookEnabled,
    workerEnabled,
    recoveryEnabled,
    storageMode,
    hasSandboxDatabaseUrl: sandboxDatabaseUrl.length > 0,
    sandboxDatabaseUrl, // internal only — NEVER log or return in API DTOs
    hasAppSecret: appSecret.length > 0,
    hasVerifyToken: verifyToken.length > 0,
    appSecret, // internal only — NEVER log or return in API DTOs
    verifyToken, // internal only — NEVER log or return in API DTOs
    apiVersion,
    maxAttempts,
    leaseSeconds,
    maxBodyBytes,
    liveExpiresAtRaw,
    allowedPageIds,
    allowedFormIds,
  });
}

const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Evaluates absolute UTC MARKETING_LEAD_ADS_LIVE_EXPIRES_AT (M04.4C-C4.2).
 * NEVER extends deadline on restart, cold start, or /health requests.
 * Fail-closed when missing, invalid, or expired in live mode.
 */
export function evaluateLiveWindow(config, nowMs = Date.now()) {
  const isLiveMode = Boolean(config?.enabled && config?.provider === 'live');
  if (!isLiveMode) {
    return Object.freeze({
      applicable: false,
      status: 'NOT_APPLICABLE',
      allowed: true,
      expiresAtIso: null,
      expiresAtMs: null,
      expired: false,
    });
  }
  const raw = String(config?.liveExpiresAtRaw || '').trim();
  if (!raw) {
    return Object.freeze({
      applicable: true,
      status: 'MISSING',
      allowed: false,
      expiresAtIso: null,
      expiresAtMs: null,
      expired: true,
    });
  }
  if (!ISO_UTC_REGEX.test(raw)) {
    return Object.freeze({
      applicable: true,
      status: 'INVALID',
      allowed: false,
      expiresAtIso: null,
      expiresAtMs: null,
      expired: true,
    });
  }
  const parsedMs = Date.parse(raw);
  if (!Number.isFinite(parsedMs)) {
    return Object.freeze({
      applicable: true,
      status: 'INVALID',
      allowed: false,
      expiresAtIso: null,
      expiresAtMs: null,
      expired: true,
    });
  }
  const expiresAtIso = new Date(parsedMs).toISOString();
  const expired = nowMs >= parsedMs;
  return Object.freeze({
    applicable: true,
    status: expired ? 'EXPIRED' : 'ACTIVE',
    allowed: !expired,
    expiresAtIso,
    expiresAtMs: parsedMs,
    expired,
  });
}

/**
 * Fail-closed guard for Live Lead Ads execution window (blocks missing, invalid, or expired UTC deadline).
 */
export function assertLiveWindowActive(config, nowMs = Date.now()) {
  const state = evaluateLiveWindow(config, nowMs);
  if (!state.applicable || state.allowed) return state;
  if (state.status === 'MISSING') {
    throw new MarketingApiError(
      'Не задан абсолютный срок Live-режима (MARKETING_LEAD_ADS_LIVE_EXPIRES_AT обязателен для live-обработки).',
      { code: 'MARKETING_LEAD_ADS_LIVE_EXPIRES_AT_MISSING', statusCode: 503, retryable: false },
    );
  }
  if (state.status === 'INVALID') {
    throw new MarketingApiError(
      'Некорректный формат MARKETING_LEAD_ADS_LIVE_EXPIRES_AT (требуется абсолютная дата UTC в ISO 8601, например 2026-12-15T12:00:00Z).',
      { code: 'MARKETING_LEAD_ADS_LIVE_EXPIRES_AT_INVALID', statusCode: 503, retryable: false },
    );
  }
  throw new MarketingApiError(
    `Абсолютный срок Live-режима истёк (${state.expiresAtIso}). Live Worker остановлен.`,
    { code: 'MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED', statusCode: 503, retryable: false },
  );
}

/**
 * Fail-closed guard: blocks live Meta Lead Ads operations whenever flags are disabled.
 */
export function assertLiveLeadAdsAllowed(config) {
  if (!config?.enabled || config.provider !== 'live') {
    throw new MarketingApiError(
      'Живое подключение Meta Lead Ads заблокировано feature flags (MARKETING_LEAD_ADS_ENABLED=false или MARKETING_LEAD_ADS_PROVIDER=mock).',
      { code: 'MARKETING_LEAD_ADS_LIVE_DISABLED', statusCode: 503, retryable: false },
    );
  }
}

/**
 * Masks phone numbers, emails, names, and secrets for safe technical logs & sanitized payloads.
 */
export function maskPhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  if (digits.length < 6) return '***';
  return `${digits.slice(0, 4)} *** ** ${digits.slice(-2)}`;
}

export function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 1) return '***@***';
  return `${s[0]}***${s.slice(at)}`;
}

export function maskFullName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '***';
  return parts.map(p => `${p[0]}***`).join(' ');
}

export function scrubSecretsAndPii(input, knownSecrets = []) {
  let str = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      str = str.replaceAll(secret, '[REDACTED_SECRET]');
    }
  }
  str = str
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/EAA[A-Za-z0-9]{16,}/g, '[REDACTED_META_TOKEN]')
    .replace(/sk-(?:proj-)?[A-Za-z0-9_\-]{16,}/g, '[REDACTED_OPENAI_KEY]')
    .replace(/access_token=[^&\s"']+/gi, 'access_token=[REDACTED_TOKEN]')
    .replace(/\+?\d[\d\s\-()]{8,16}\d/g, (m) => maskPhone(m))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskEmail(m));
  return str;
}
