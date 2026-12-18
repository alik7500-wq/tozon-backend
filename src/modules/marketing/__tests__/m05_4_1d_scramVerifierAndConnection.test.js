import { describe, expect, it } from 'vitest';
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { buildPostgresScramSha256Verifier } from '../../../../scripts/generateScramVerifier.mjs';

describe('M05.4.1D — PostgreSQL SCRAM-SHA-256 Verifier Verification', () => {
  it('generates RFC 5802 / PostgreSQL-valid SCRAM-SHA-256 verifier and applies cleanly to tozon_marketing_readonly in isolated PGlite', async () => {
    const testPassword = 'Synthetic_Test_Only_Password_2026_AbCdEf12';
    const verifier = buildPostgresScramSha256Verifier(testPassword);

    // 1. Validate exact PostgreSQL SCRAM-SHA-256 format
    const m = verifier.match(/^SCRAM-SHA-256\$(\d+):([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/);
    expect(m).not.toBeNull();
    const iterations = Number(m[1]);
    const salt = Buffer.from(m[2], 'base64');
    const storedKey = Buffer.from(m[3], 'base64');
    const serverKey = Buffer.from(m[4], 'base64');
    expect(iterations).toBe(4096);
    expect(salt.length).toBe(16);
    expect(storedKey.length).toBe(32);
    expect(serverKey.length).toBe(32);

    // 2. Independently recompute RFC 5802 StoredKey & ServerKey
    const salted = pbkdf2Sync(Buffer.from(testPassword, 'utf8'), salt, iterations, 32, 'sha256');
    const expectedStored = createHash('sha256').update(createHmac('sha256', salted).update('Client Key').digest()).digest();
    const expectedServer = createHmac('sha256', salted).update('Server Key').digest();
    expect(storedKey.equals(expectedStored)).toBe(true);
    expect(serverKey.equals(expectedServer)).toBe(true);

    // 3. Apply directly to role in isolated PGlite & confirm PostgreSQL stores verifier verbatim (no double-hashing)
    const pg = new PGlite();
    await pg.exec(`
      CREATE ROLE tozon_marketing_readonly LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
      ALTER ROLE tozon_marketing_readonly WITH PASSWORD '${verifier}';
    `);
    const res = await pg.query(`SELECT rolpassword FROM pg_authid WHERE rolname = 'tozon_marketing_readonly'`);
    expect(res.rows[0].rolpassword).toBe(verifier);
    await pg.close();
  });
});
