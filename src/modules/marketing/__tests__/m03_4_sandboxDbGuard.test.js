import { describe, expect, it } from 'vitest';
import { assertSafeTestDatabase } from '../../../db/connection.js';

function makeFakeJwt(payloadObj) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${payload}.sandbox-signature`;
}

describe('M03.4 §5 — Fail-Closed Sandbox Production DB Guard', () => {
  it('sanitizes process.env in Vitest so Production Supabase URL and service_role are never loaded', () => {
    expect(process.env.SUPABASE_URL).toBe('http://127.0.0.1:54321');
    expect(process.env.SUPABASE_URL).not.toContain('supabase.co');
    expect(process.env.SUPABASE_URL).not.toContain('yeslzrrcwgcqfxhgbrqk');
    expect(process.env.SUPABASE_SERVICE_ROLE_KEY).toBe('');
  });

  it('blocks Production Supabase URL even if a legacy test overwrites NODE_ENV=development inside Vitest', () => {
    const bypassedEnv = {
      NODE_ENV: 'development',
      VITEST: 'true',
      SUPABASE_URL: 'https://yeslzrrcwgcqfxhgbrqk.supabase.co',
    };
    expect(() => assertSafeTestDatabase(bypassedEnv)).toThrow('FATAL_TEST_DATABASE_IS_PRODUCTION');
  });

  it('blocks service_role JWTs inside test runtime (FATAL_TEST_PRODUCTION_SERVICE_ROLE_FORBIDDEN)', () => {
    const fakeServiceRoleJwt = makeFakeJwt({ role: 'service_role', iss: 'supabase' });
    const envWithServiceRole = {
      NODE_ENV: 'test',
      TEST_SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: fakeServiceRoleJwt,
    };
    expect(() => assertSafeTestDatabase(envWithServiceRole)).toThrow('FATAL_TEST_PRODUCTION_SERVICE_ROLE_FORBIDDEN');
  });

  it('blocks outbound fetch() network calls to Production Supabase hosts fail-closed', async () => {
    await expect(
      fetch('https://yeslzrrcwgcqfxhgbrqk.supabase.co/rest/v1/users?select=id'),
    ).rejects.toThrow('FATAL_TEST_NETWORK_PRODUCTION_DB_BLOCKED');

    await expect(
      fetch('https://any-prod-project.supabase.co/auth/v1/health'),
    ).rejects.toThrow('FATAL_TEST_NETWORK_PRODUCTION_DB_BLOCKED');
  });
});
