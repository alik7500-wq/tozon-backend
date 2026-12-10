import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const migration = readFileSync(new URL('../../../db/migrations/20261211000000_sms_payom_delivery_review.sql', import.meta.url), 'utf8');
let db;

async function insertAttempt({ phone = '+992900000001', message = 'Тест', paymentId = null, status = 'queued', errorCode = null } = {}) {
  const result = await db.query(
    'INSERT INTO sms_messages(phone, message, payment_id, status, error_code) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [phone, message, paymentId, status, errorCode]
  );
  return result.rows[0].id;
}

const start = id => db.query("UPDATE sms_messages SET status = 'sending' WHERE id = $1", [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE TABLE sms_messages (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      phone text NOT NULL, message text NOT NULL, payment_id bigint,
      provider text NOT NULL DEFAULT 'PAYOM', sender_name text NOT NULL DEFAULT 'TOZON-PLAZA',
      status text NOT NULL CHECK (status IN ('queued','sending','sent','delivered','failed')),
      error_code text, sent_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.exec(migration);
  await db.exec(migration);
});

beforeEach(async () => {
  await db.exec('TRUNCATE sms_messages');
});

afterAll(async () => {
  await db?.close();
});

describe('Payom dispatch guard', () => {
  it('blocks a parallel attempt, a retry after timeout and a retry after confirmed delivery', async () => {
    const first = await insertAttempt();
    const retry = await insertAttempt();
    const attempts = await Promise.allSettled([start(first), start(retry)]);
    expect(attempts[0].status).toBe('fulfilled');
    expect(attempts[1].reason).toMatchObject({ code: 'P4091' });
    await db.query("UPDATE sms_messages SET status = 'delivery_unknown', error_code = 'PAYOM_TIMEOUT' WHERE id = $1", [first]);
    await expect(start(retry)).rejects.toMatchObject({ code: 'P4091' });
    await db.query("UPDATE sms_messages SET payom_checked_status = 'delivered', payom_checked_at = now() WHERE id = $1", [first]);
    await expect(start(retry)).rejects.toMatchObject({ code: 'P4091' });
  });

  it('protects legacy timeouts and allows retry after verifying Payom did not accept the SMS', async () => {
    const previous = await insertAttempt({ status: 'failed', errorCode: 'PAYOM_TIMEOUT' });
    const retry = await insertAttempt();
    await expect(start(retry)).rejects.toMatchObject({ code: 'P4091' });
    await db.query("UPDATE sms_messages SET payom_checked_status = 'not_accepted', payom_checked_at = now() WHERE id = $1", [previous]);
    await expect(start(retry)).resolves.toBeDefined();
  });

  it('does not block other recipients or a different message, and guards matching payment confirmations', async () => {
    await insertAttempt({ status: 'delivery_unknown', paymentId: 87 });
    await expect(start(await insertAttempt({ phone: '+992900000002' }))).resolves.toBeDefined();
    await expect(start(await insertAttempt({ message: 'Другой текст' }))).resolves.toBeDefined();
    await expect(start(await insertAttempt({ message: 'Другой язык', paymentId: 87 })))
      .rejects.toMatchObject({ code: 'P4091' });
  });
});
