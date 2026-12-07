import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('./restrict-sensitive-data.sql', import.meta.url), 'utf8');
export const protectedTables = [
  'users', 'leads', 'lead_notes', 'deals', 'deal_audit_logs', 'deal_payment_schedules',
  'payments', 'expenses', 'cash_transfers', 'identity_documents',
  'passport_ai_audit_logs', 'finance_audit_backups'
];
export const signatures = [
  'create_atomic_expense(uuid,bigint,varchar,date,varchar,varchar,text,integer,varchar,numeric,numeric,numeric,varchar)',
  'create_atomic_payment(integer,integer,integer,date,text,text,text,uuid,integer,text,text,text,numeric,numeric,numeric)',
  'create_income_payment_atomic(jsonb)',
  'fn_log_unit_status_change()',
  'update_deal_atomic(bigint,bigint,jsonb,jsonb,jsonb)',
  'void_income_payment_atomic(integer,integer,text)'
];

export async function checkAccess(db) {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ${[...protectedTables, 'units'].map(table => `
      CREATE TABLE public.${table} (id integer PRIMARY KEY, amount integer NOT NULL);
      GRANT ALL ON public.${table} TO anon, authenticated, service_role;
    `).join('')}
    GRANT SELECT (amount), UPDATE (amount) ON public.payments TO anon;
    INSERT INTO public.payments VALUES (1, 7510);
    ${signatures.map(signature => `
      CREATE FUNCTION public.${signature} RETURNS integer
      LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT 1';
    `).join('')}
  `);

  await db.exec(migration);
  await db.exec(migration);

  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    for (const table of protectedTables) {
      await assert.rejects(db.query(`SELECT amount FROM public.${table} WHERE false`), { code: '42501' });
      await assert.rejects(db.query(`UPDATE public.${table} SET amount=0 WHERE false`), { code: '42501' });
    }
    await assert.rejects(db.query("SELECT public.create_income_payment_atomic('{}'::jsonb)"), { code: '42501' });
    await db.query('SELECT id FROM public.units WHERE false');
    await db.exec('RESET ROLE');
  }

  const { rows: [{ count }] } = await db.query(
    "SELECT count(*)::int AS count FROM pg_class WHERE relnamespace='public'::regnamespace AND relrowsecurity"
  );
  assert.equal(count, protectedTables.length);

  await db.exec('SET ROLE service_role');
  assert.equal((await db.query('SELECT amount FROM public.payments WHERE id=1')).rows[0].amount, 7510);
  await db.query('UPDATE public.payments SET amount=8000 WHERE false');
  assert.equal((await db.query("SELECT public.create_income_payment_atomic('{}'::jsonb) AS result")).rows[0].result, 1);
  await db.exec('RESET ROLE');
}
