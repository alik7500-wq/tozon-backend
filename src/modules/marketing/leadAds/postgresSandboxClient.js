import postgres from 'postgres';
import { MarketingApiError } from '../errors/marketingErrors.js';
import { scrubSecretsAndPii } from './leadAds.config.js';

/**
 * Known Production / non-sandbox identifiers that MUST NEVER be reachable from Marketing Sandbox.
 */
const FORBIDDEN_DB_SUBSTRINGS = Object.freeze([
  'yeslzrrcwgcqfxhgbrqk', // TOZON CRM Production Supabase project ref
  'poputki',              // POPUTKI.ONLINE isolated product
]);

/**
 * Validates that a PostgreSQL connection URI is strictly isolated from Production TOZON CRM
 * and POPUTKI.ONLINE before any socket is opened (fail-closed).
 * NEVER includes credentials or raw connection strings in thrown errors.
 */
export function assertSafeMarketingSandboxDbUrl(connectionString, { env = process.env } = {}) {
  const raw = String(connectionString || '').trim();
  if (!raw) {
    throw new MarketingApiError(
      'MARKETING_SANDBOX_DATABASE_URL не задан при включённом режиме постоянного хранилища (fail-closed).',
      { code: 'FATAL_MARKETING_SANDBOX_DB_NOT_CONFIGURED', statusCode: 503, retryable: false },
    );
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MarketingApiError(
      'MARKETING_SANDBOX_DATABASE_URL имеет некорректный формат PostgreSQL URI (fail-closed).',
      { code: 'FATAL_MARKETING_SANDBOX_DB_INVALID_URI', statusCode: 503, retryable: false },
    );
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new MarketingApiError(
      'MARKETING_SANDBOX_DATABASE_URL должен использовать протокол postgres:// или postgresql://.',
      { code: 'FATAL_MARKETING_SANDBOX_DB_INVALID_PROTOCOL', statusCode: 503, retryable: false },
    );
  }

  const hostLower = String(parsed.hostname || '').toLowerCase();
  const userLower = String(parsed.username || '').toLowerCase();
  const dbLower = String(parsed.pathname || '').toLowerCase();
  const combinedSafe = `${hostLower} ${userLower} ${dbLower}`;

  for (const forbidden of FORBIDDEN_DB_SUBSTRINGS) {
    if (combinedSafe.includes(forbidden)) {
      throw new MarketingApiError(
        `Подключение Marketing Sandbox к запрещённой базе данных заблокировано (${forbidden}).`,
        { code: 'FATAL_MARKETING_SANDBOX_PRODUCTION_DB_FORBIDDEN', statusCode: 503, retryable: false },
      );
    }
  }

  // Explicitly prevent accidental reuse of Production CRM env vars
  const prodDbUrl = String(env?.DATABASE_URL || '').trim();
  if (prodDbUrl && raw === prodDbUrl) {
    throw new MarketingApiError(
      'MARKETING_SANDBOX_DATABASE_URL не может совпадать с DATABASE_URL основного CRM (fail-closed).',
      { code: 'FATAL_MARKETING_SANDBOX_PRODUCTION_DB_FORBIDDEN', statusCode: 503, retryable: false },
    );
  }

  const isLocalHost = hostLower === '127.0.0.1' || hostLower === 'localhost' || hostLower === '::1';
  const sslMode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
  if (!isLocalHost && sslMode === 'disable') {
    throw new MarketingApiError(
      'Удалённое подключение к Supabase Marketing Sandbox без TLS (sslmode=disable) запрещено.',
      { code: 'FATAL_MARKETING_SANDBOX_SSL_REQUIRED', statusCode: 503, retryable: false },
    );
  }

  return Object.freeze({
    host: hostLower,
    port: Number(parsed.port || 5432),
    database: parsed.pathname.replace(/^\//, '') || 'postgres',
    isLocalHost,
  });
}

/**
 * Creates a lightweight (~3 MiB RSS) PostgreSQL client compatible with LeadQueueRepository's
 * `.query(text, params)` contract and Supabase Transaction/Session Pooler (PgBouncer).
 */
export function createPostgresSandboxClient(connectionString, { env = process.env, maxConnections = 5, connectTimeoutSeconds = 10 } = {}) {
  const safeMeta = assertSafeMarketingSandboxDbUrl(connectionString, { env });

  const sql = postgres(connectionString, {
    max: Math.max(1, Math.min(10, Number(maxConnections || 5))),
    idle_timeout: 20,
    connect_timeout: Math.max(2, Math.min(30, Number(connectTimeoutSeconds || 10))),
    prepare: false, // Required for Supabase Transaction Pooler (port 6543)
    ssl: safeMeta.isLocalHost ? false : 'require',
    onnotice: () => {},
  });

  return {
    meta: safeMeta,

    async query(text, params = []) {
      try {
        const rows = await sql.unsafe(text, params);
        return { rows: Array.from(rows) };
      } catch (err) {
        const safeErr = new Error(scrubSecretsAndPii(err?.message || 'POSTGRES_QUERY_ERROR', [connectionString]));
        safeErr.code = err?.code || 'POSTGRES_QUERY_ERROR';
        throw safeErr;
      }
    },

    async healthCheck() {
      const res = await this.query('SELECT 1 AS ok');
      return Boolean(res?.rows?.[0]?.ok === 1);
    },

    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}
