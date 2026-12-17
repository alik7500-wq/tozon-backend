import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => ({})) }));
vi.mock('dotenv/config', () => ({}));

async function loadConnection({ mode = 'service_role', legacyKey = 'fixture-client', serviceKey }) {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('SUPABASE_KEY', legacyKey);
  vi.stubEnv('SUPABASE_SERVER_ACCESS', mode);
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', serviceKey);
  return import('../../src/db/connection.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('uses only the configured server client in secure mode', async () => {
  const connection = await loadConnection({ legacyKey: undefined, serviceKey: 'fixture-server' });
  expect(connection.connectDB()).toBe(connection.getServiceDB());
  expect(connection.getDB()).toBe(connection.getServiceDB());
  expect(createClient).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1', 'fixture-server', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
});

it.each([undefined, 'fixture-client'])('fails closed for an unavailable or reused server key', async serviceKey => {
  const connection = await loadConnection({ serviceKey });
  expect(() => connection.connectDB()).toThrow('SUPABASE_SERVICE_ROLE_KEY_REQUIRED');
  expect(createClient).not.toHaveBeenCalled();
});

it('preserves the existing connection until secure mode is enabled', async () => {
  const connection = await loadConnection({ mode: '', serviceKey: 'fixture-server' });
  connection.connectDB();
  expect(createClient).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1', 'fixture-client');
});
