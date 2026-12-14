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
  const liveWindowMinutes = Math.max(1, Math.min(30, Number(env.MARKETING_LEAD_ADS_LIVE_WINDOW_MINUTES || 30)));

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
    liveWindowMinutes,
    allowedPageIds,
    allowedFormIds,
  });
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
