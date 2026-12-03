import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { canAccessManualProject } from '../manualNotifications.controller.js';
import { normalizePhoneNumber } from '../../../utils/phoneNormalizer.js';

it('requires an explicit project grant for a staff member', () => {
  const employee = { role: 'SALES_MANAGER', permissions: ['sms.send', 'sms.project.7'] };
  expect(canAccessManualProject(employee, 7)).toBe(true);
  expect(canAccessManualProject(employee, 8)).toBe(false);
  expect(canAccessManualProject(employee, null)).toBe(false);
  expect(canAccessManualProject({ role: 'DIRECTOR' }, 8)).toBe(true);
});

it.each([
  ['009001234567', '+9001234567', 'INTL'],
  ['00998901234567', '+998901234567', 'INTL'],
  ['(0) 921234567', '+992921234567', 'TJ'],
  ['8992921234567', '+992921234567', 'TJ']
])('normalizes %s', (raw, normalized, country) => {
  expect(normalizePhoneNumber(raw)).toMatchObject({ isValid: true, normalized, country });
});

it('rejects letters and malformed Tajik country codes', () => {
  expect(normalizePhoneNumber('call 921234567').isValid).toBe(false);
  expect(normalizePhoneNumber('+99292123456').isValid).toBe(false);
});

it('applies the migration twice, restricts client roles, and enforces one confirmation', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE projects (id integer PRIMARY KEY);
      CREATE TABLE leads (id integer PRIMARY KEY);
      CREATE TABLE users (id integer PRIMARY KEY);
      CREATE TABLE deals (id integer PRIMARY KEY);
      CREATE TABLE sms_events (
        id bigint PRIMARY KEY, client_id integer, deal_id integer, status text,
        cancelled_by integer, cancelled_at timestamptz, updated_at timestamptz, cancel_reason text
      );
      INSERT INTO sms_events VALUES (1, 1, NULL, 'AWAITING_CONFIRMATION');
      GRANT SELECT, UPDATE ON sms_events TO service_role;
      INSERT INTO projects VALUES (1); INSERT INTO leads VALUES (1); INSERT INTO users VALUES (1);
    `);
    const migration = readFileSync(new URL('../../../db/migrations/20261202_manual_notification_history.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec('SET ROLE authenticated');
    await expect(db.query('SELECT * FROM manual_notification_history')).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE; SET ROLE service_role');
    const insert = `INSERT INTO manual_notification_history
      (operation_id, project_id, client_id, created_by, channel, language, phone, message, status, parent_id, sms_event_id)
      VALUES ($1, 1, 1, 1, 'TELEGRAM', 'tj', '+79000000000', 'Салом', $2, $3, 1) RETURNING id`;
    const request = await db.query(insert, ['00000000-0000-0000-0000-000000000001', 'LINK_REQUESTED', null]);
    const parent = request.rows[0].id;
    await expect(db.query(insert, ['00000000-0000-0000-0000-000000000001', 'LINK_REQUESTED', null])).rejects.toMatchObject({ code: '23505' });
    await db.exec("UPDATE sms_events SET status = 'PROCESSING' WHERE id = 1");
    await expect(db.query(insert, ['00000000-0000-0000-0000-000000000002', 'MANUALLY_CONFIRMED', parent])).rejects.toMatchObject({ code: '55000' });
    await db.exec("UPDATE sms_events SET status = 'AWAITING_CONFIRMATION' WHERE id = 1");
    await db.query(insert, ['00000000-0000-0000-0000-000000000002', 'MANUALLY_CONFIRMED', parent]);
    expect((await db.query('SELECT status, cancel_reason FROM sms_events WHERE id = 1')).rows)
      .toEqual([{ status: 'CANCELLED', cancel_reason: 'MANUAL_MESSENGER_CONFIRMED' }]);
    await expect(db.query(insert, ['00000000-0000-0000-0000-000000000003', 'MANUALLY_CONFIRMED', parent])).rejects.toMatchObject({ code: '23505' });
    await expect(db.query(insert, ['00000000-0000-0000-0000-000000000004', 'DELIVERED', parent])).rejects.toMatchObject({ code: '23514' });
  } finally {
    await db.close();
  }
}, 15000);
