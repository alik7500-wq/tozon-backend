/**
 * Fail-Closed Sandbox Test Environment Guard (M03.4 §5).
 * Loaded automatically by Vitest BEFORE any test module or dotenv/config executes.
 *
 * Guarantees:
 * 1. Prevents `.env` from leaking Production Supabase URL or service_role keys into tests
 *    (dotenv does not overwrite already-defined process.env variables).
 * 2. Blocks any outbound fetch() attempt to *.supabase.co or Production project ref.
 */

const PRODUCTION_REF = 'yeslzrrcwgcqfxhgbrqk';
const BLOCKED_SUPABASE_HOST_RX = /(?:yeslzrrcwgcqfxhgbrqk|\.supabase\.co)/i;

// Override env vars BEFORE dotenv/config can populate Production values from .env
process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_KEY = 'sandbox-test-anon-key-not-production';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SERVER_ACCESS = '';
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'sandbox-test-only-jwt-secret-not-production';
}

// Fail-closed outbound fetch guard against any Production Supabase network request
if (typeof globalThis.fetch === 'function' && !globalThis.__TOZON_SUPABASE_FETCH_GUARDED__) {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string'
      ? input
      : (input instanceof URL ? input.toString() : String(input?.url || ''));
    if (BLOCKED_SUPABASE_HOST_RX.test(url) || url.includes(PRODUCTION_REF)) {
      throw new Error(`FATAL_TEST_NETWORK_PRODUCTION_DB_BLOCKED: outbound test request to Production Supabase host is strictly forbidden`);
    }
    return originalFetch(input, init);
  };
  globalThis.__TOZON_SUPABASE_FETCH_GUARDED__ = true;
}
