import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it, vi } from 'vitest';
import { getServiceDB } from '../../../db/connection.js';
import { checkPermission } from '../../../middleware/auth.middleware.js';
import { canAccessManualProject, confirmManualNotification, listManualNotifications } from '../manualNotifications.controller.js';
import { normalizePhoneNumber } from '../../../utils/phoneNormalizer.js';

vi.mock(import('../../../db/connection.js'), async importOriginal => ({
  ...await importOriginal(),
  getServiceDB: vi.fn()
}));

const operation = '00000000-0000-4000-8000-000000000001';
const employee = { id: 5, role: 'SALES_MANAGER', permissions: ['sms.send', 'sms.project.7'] };

function journalFixture(rows) {
  const insert = vi.fn(row => {
    // These two unique constraints are also exercised below against the actual migration.
    if (rows.some(r => r.operation_id === row.operation_id || r.parent_id === row.parent_id)) {
      return { error: { code: '23505' } };
    }
    const data = { ...row, id: Math.max(...rows.map(r => r.id)) + 1 };
    rows.push(data);
    return { data };
  });
  const from = vi.fn(() => {
    let selected = [...rows];
    const query = {
      select: () => query,
      eq: (key, value) => { selected = selected.filter(row => row[key] === value); return query; },
      in: (key, values) => {
        selected = selected.filter(row => values.some(value => String(row[key]) === String(value)));
        return query;
      },
      not: key => { selected = selected.filter(row => row[key] !== null); return query; },
      order: key => { selected.sort((a, b) => b[key] - a[key]); return query; },
      limit: size => { selected = selected.slice(0, size); return query; },
      maybeSingle: async () => ({ data: selected[0] ?? null }),
      insert: row => ({ select: () => ({ single: async () => insert(row) }) }),
      then: resolve => resolve({ data: selected })
    };
    return query;
  });
  getServiceDB.mockReturnValue({ from });
  return { from, insert };
}

function original(id, projectId = 7, clientId = 4) {
  return {
    id, project_id: projectId, client_id: clientId, created_by: employee.id,
    channel: 'TELEGRAM', language: 'tj', phone: '+79000000000', message: 'Салом',
    status: 'LINK_REQUESTED', parent_id: null
  };
}

async function call(endpoint, permission, request) {
  const req = {
    method: permission === 'sms.history' ? 'GET' : 'POST',
    user: employee, ...request
  };
  const res = { set: vi.fn(), json: vi.fn() };
  const next = vi.fn();
  checkPermission(permission)(req, res, next);
  if (!next.mock.lastCall?.[0]) await endpoint(req, res, next);
  return next.mock.lastCall?.[0] || res.json.mock.lastCall?.[0]?.data;
}

it('returns the latest 100 of 103 authorized originals with matching late confirmations', async () => {
  const originals = Array.from({ length: 103 }, (_, index) => original(index + 1));
  const confirmation = (parent, id, overrides = {}) => ({
    ...parent, id, parent_id: parent.id, status: 'MANUALLY_CONFIRMED', ...overrides
  });
  const late = confirmation(originals[3], 250);
  journalFixture([
    ...originals, original(201, 8), original(202, 7, 44), original(203, null),
    late, confirmation(originals[2], 251), confirmation(originals[4], 252, { client_id: 44 }),
    confirmation(originals[5], 253, { project_id: 8 }),
    confirmation(originals[6], 254, { created_by: 6 })
  ]);

  const rows = await call(listManualNotifications, 'sms.history', { query: { clientId: '4' } });
  expect(rows.map(row => row.id)).toEqual([250, ...originals.slice(3).reverse().map(row => row.id)]);
  expect(rows.find(row => row.parent_id === 4)).toEqual(late);
});

it('enforces author and project before a write, and returns the same confirmation on retries', async () => {
  const parent = original(4);
  const { insert } = journalFixture([parent]);
  const confirm = (user, operationId = operation) => call(confirmManualNotification, 'sms.send', {
    params: { id: '4' }, body: { operationId }, user
  });

  expect(await confirm({ ...employee, id: 6 })).toMatchObject({ statusCode: 404 });
  expect(await confirm({ ...employee, permissions: ['sms.send', 'sms.project.8'] })).toMatchObject({ statusCode: 403 });
  expect(insert).not.toHaveBeenCalled();

  const confirmed = await confirm(employee);
  expect(confirmed).toMatchObject({ status: 'MANUALLY_CONFIRMED', parent_id: 4, created_by: employee.id });
  const newOperation = '00000000-0000-4000-8000-000000000002';
  expect(await confirm(employee)).toEqual(confirmed);
  expect(await confirm(employee, newOperation)).toEqual(confirmed);
  const rows = await call(listManualNotifications, 'sms.history', { query: { clientId: '4' } });
  expect(rows).toEqual([confirmed, parent]);
});

it.each([
  ['ADMIN', undefined, [], [2, 1]],
  ['DIRECTOR', [8], [], [2]],
  ['FINANCE_MANAGER', [7], ['sms.history'], [1]],
  ['FINANCE_MANAGER', [7], [], null],
  ['SALES_MANAGER', [8], ['sms.send', 'sms.project.7'], [2]],
  ['SALES_MANAGER', [], ['sms.send'], []]
])('applies SMS permission and project scope for %s (%j)', async (role, assigned_project_ids, permissions, ids) => {
  journalFixture([original(1), original(2, 8)]);
  const rows = await call(listManualNotifications, 'sms.history', {
    user: { role, assigned_project_ids, permissions }, query: { clientId: '4' }
  });
  if (ids === null) expect(rows).toMatchObject({ statusCode: 403 });
  else expect(rows.map(row => row.id)).toEqual(ids);
});

it('does not permit a history-only employee to confirm', async () => {
  const { from } = journalFixture([original(4)]);
  const result = await call(confirmManualNotification, 'sms.send', {
    user: { ...employee, permissions: ['sms.history', 'sms.project.7'] },
    params: { id: '4' }, body: { operationId: operation }
  });
  expect(result).toMatchObject({ statusCode: 403 });
  expect(from).not.toHaveBeenCalled();
});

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
