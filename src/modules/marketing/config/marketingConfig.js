import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockMetaPlatformAdapter } from '../adapters/meta/mockMetaPlatform.adapter.js';
import { MetaMarketingPlatformAdapter } from '../adapters/meta/metaMarketingPlatform.adapter.js';

export const TOZON_PLAZA_PROJECT_ID = 3;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_MARKETING_ENV_PATH = path.resolve(__dirname, '../../../../.env.marketing.local');

function readLocalMarketingEnv(envPath = LOCAL_MARKETING_ENV_PATH) {
  try {
    if (!fs.existsSync(envPath)) return {};
    const parsed = {};
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      parsed[key] = val;
    }
    return parsed;
  } catch {
    return {};
  }
}

/**
 * Resolves marketing runtime configuration without ever logging or exposing secrets.
 */
export function resolveMarketingConfig(envOverride = null, { allowLocalFile = process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'production' } = {}) {
  const localEnv = allowLocalFile ? readLocalMarketingEnv() : {};
  const src = envOverride || { ...localEnv, ...process.env };

  const rawMode = String(src.MARKETING_ADAPTER_MODE || '').trim().toLowerCase();
  const accessToken = String(src.META_MARKETING_ACCESS_TOKEN || src.META_ACCESS_TOKEN || '').trim();
  const adAccountId = String(src.META_MARKETING_AD_ACCOUNT_ID || src.META_AD_ACCOUNT_ID || '').trim();
  const appId = String(src.META_MARKETING_APP_ID || src.META_APP_ID || '').trim();
  const businessId = String(src.META_MARKETING_BUSINESS_ID || src.META_BUSINESS_ID || '').trim();

  const mode = rawMode === 'live'
    ? 'live'
    : rawMode === 'mock'
      ? 'mock'
      : (accessToken && adAccountId ? 'live' : 'mock');

  return {
    mode,
    projectId: TOZON_PLAZA_PROJECT_ID,
    accessToken,
    adAccountId: mode === 'live' ? adAccountId : (adAccountId || 'act_9000000001'),
    appId: appId || 'unknown',
    businessId: businessId || null,
    cacheTtlMs: Number(src.MARKETING_CACHE_TTL_MS ?? 60000),
    timeoutMs: Number(src.MARKETING_HTTP_TIMEOUT_MS ?? 10000),
  };
}

export function createMarketingPlatformAdapter(config = resolveMarketingConfig(), extraOptions = {}) {
  if (config.mode === 'live') {
    return new MetaMarketingPlatformAdapter({
      accessToken: config.accessToken,
      adAccountId: config.adAccountId,
      appId: config.appId,
      cacheTtlMs: config.cacheTtlMs,
      timeoutMs: config.timeoutMs,
      ...extraOptions,
    });
  }
  return new MockMetaPlatformAdapter(extraOptions);
}
