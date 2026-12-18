#!/usr/bin/env node
/**
 * M05.4.1D — RFC 5802 / PostgreSQL SCRAM-SHA-256 Verifier Builder.
 * Reads plaintext password from STDIN (never CLI args, never logs secrets)
 * and writes ONLY the PostgreSQL SCRAM-SHA-256 verifier to STDOUT.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function buildPostgresScramSha256Verifier(password, { iterations = 4096, saltBytes = null } = {}) {
  const pw = String(password || '');
  if (pw.length < 16) {
    throw new Error('PASSWORD_TOO_SHORT: Password must be at least 16 characters.');
  }
  const salt = saltBytes ? Buffer.from(saltBytes) : randomBytes(16);
  const saltedPassword = pbkdf2Sync(Buffer.from(pw, 'utf8'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', saltedPassword).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', saltedPassword).update('Server Key').digest();

  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    const pw = raw.replace(/\r?\n$/, '');
    const verifier = buildPostgresScramSha256Verifier(pw);
    process.stdout.write(verifier);
  });
}
