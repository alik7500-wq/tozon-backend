/**
 * R09.5.1: Remaining Acceptance Verification on Unified PostgreSQL 17.6 + PostgREST + Real Express API
 *
 * Scenarios verified (synthetic data + real HTTP API):
 *   - A06: One contact across multiple projects (project access isolation preserved)
 *   - A07: Same full_name, different phones (not auto-merged into one contact)
 *   - A39: Automated tasks / system notes excluded from manager first-response analytics
 *   - A41: Historical seller preserved in deals & performance analytics after lead reassignment
 *   - A43: KPI, drilldown, and Excel export convergence (1:1 parity)
 *   - A50: Deals, installment schedules, initial payments, and cash desks under active guard triggers
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import { checkEnvironmentSafety } from './load-test-gap09-n02.mjs';

const safety = checkEnvironmentSafety(process.env);
if (!safety.ok) {
  console.error(JSON.stringify({ status: safety.status, reason: safety.reason }, null, 2));
  process.exit(safety.exitCode || 1);
}

const pgrstUrl = (process.env.TEST_SUPABASE_URL || 'http://127.0.0.1:55433').replace(/\/$/, '');
const pgrstSecret = process.env.PGRST_JWT_SECRET || 'tozon_r09_4a_staging_jwt_secret_at_least_32_chars';
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY
  || jwt.sign({ role: 'service_role', iss: 'postgrest' }, pgrstSecret, { expiresIn: '1h' });
const anonKey = process.env.TEST_SUPABASE_ANON_KEY
  || jwt.sign({ role: 'anon', iss: 'postgrest' }, pgrstSecret, { expiresIn: '1h' });

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = pgrstUrl;
process.env.SUPABASE_KEY = anonKey;
process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
process.env.JWT_SECRET = process.env.JWT_SECRET || `r0951_jwt_${crypto.randomBytes(6).toString('hex')}`;
process.env.INSTAGRAM_LIVE_SYNC_ENABLED = 'false';
process.env.MOIZVONKI_ENABLED = 'false';
process.env.CALL_AI_WORKER_ENABLED = 'false';
process.env.TELEGRAM_BOT_ENABLED = 'false';

const sql = postgres(process.env.TEST_DATABASE_URL, { max: 4 });
const runId = crypto.randomBytes(4).toString('hex');
const outPath = process.env.R09_5_1_OUT || null;

const tracker = {
  projectIds: [],
  buildingIds: [],
  sectionIds: [],
  floorIds: [],
  unitIds: [],
  userIds: [],
  contactIds: [],
  leadIds: [],
  dealIds: [],
  dictionaryIds: []
};

let server = null;

try {
  const { connectDB } = await import('../db/connection.js');
  connectDB();
  const { app } = await import('../app.js');
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const nowIso = new Date().toISOString();

  // Seed 2 projects, buildings, sections, floors, units, roles, 3 users (ADMIN, M1->P1, M2->P2), CASH_DESK
  const [p1] = await sql`
    INSERT INTO public.projects (name, code, developer_name, address, created_at, updated_at)
    VALUES (${`R0951_${runId}_P1`}, ${`R51P1-${runId}`}, 'Tozon Dev', 'Addr 1', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [p2] = await sql`
    INSERT INTO public.projects (name, code, developer_name, address, created_at, updated_at)
    VALUES (${`R0951_${runId}_P2`}, ${`R51P2-${runId}`}, 'Tozon Dev', 'Addr 2', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  tracker.projectIds.push(Number(p1.id), Number(p2.id));

  const [b1] = await sql`INSERT INTO public.buildings (project_id, name, code, created_at, updated_at) VALUES (${p1.id}, 'B1', ${`R51B1-${runId}`}, ${nowIso}, ${nowIso}) RETURNING id`;
  const [b2] = await sql`INSERT INTO public.buildings (project_id, name, code, created_at, updated_at) VALUES (${p2.id}, 'B2', ${`R51B2-${runId}`}, ${nowIso}, ${nowIso}) RETURNING id`;
  tracker.buildingIds.push(Number(b1.id), Number(b2.id));

  const [s1] = await sql`INSERT INTO public.sections (building_id, name, code, created_at, updated_at) VALUES (${b1.id}, 'S1', ${`R51S1-${runId}`}, ${nowIso}, ${nowIso}) RETURNING id`;
  const [s2] = await sql`INSERT INTO public.sections (building_id, name, code, created_at, updated_at) VALUES (${b2.id}, 'S2', ${`R51S2-${runId}`}, ${nowIso}, ${nowIso}) RETURNING id`;
  tracker.sectionIds.push(Number(s1.id), Number(s2.id));

  const [f1] = await sql`INSERT INTO public.floors (section_id, floor_number, name, created_at, updated_at) VALUES (${s1.id}, 1, 'F1', ${nowIso}, ${nowIso}) RETURNING id`;
  const [f2] = await sql`INSERT INTO public.floors (section_id, floor_number, name, created_at, updated_at) VALUES (${s2.id}, 1, 'F2', ${nowIso}, ${nowIso}) RETURNING id`;
  tracker.floorIds.push(Number(f1.id), Number(f2.id));

  const [u1] = await sql`
    INSERT INTO public.units (floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, status, created_at, updated_at)
    VALUES (${f1.id}, ${`R51-U1-${runId}`}, 2, 6500, 1000000, 'AVAILABLE', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  const [u2] = await sql`
    INSERT INTO public.units (floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, status, created_at, updated_at)
    VALUES (${f1.id}, ${`R51-U2-${runId}`}, 3, 8000, 1000000, 'AVAILABLE', ${nowIso}, ${nowIso})
    RETURNING id
  `;
  tracker.unitIds.push(Number(u1.id), Number(u2.id));

  await sql`
    INSERT INTO public.crm_roles (code, name, is_system)
    VALUES ('ADMIN', 'Admin', true), ('SALES_MANAGER', 'Sales Manager', true)
    ON CONFLICT (code) DO NOTHING
  `;
  const pwHash = '$2b$10$r0951syntheticplaceholderhash0000000000000000000000000';
  const [adm] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, all_projects_access, created_at, updated_at)
    VALUES (${`R0951_${runId}_Admin`}, ${`r0951_adm_${runId}@test.local`}, ${pwHash}, 'ADMIN', 1, true, ${nowIso}, ${nowIso})
    RETURNING id, role, name, email
  `;
  const [m1] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, created_at, updated_at)
    VALUES (${`R0951_${runId}_Mgr1`}, ${`r0951_m1_${runId}@test.local`}, ${pwHash}, 'SALES_MANAGER', 1, true, false, ${nowIso}, ${nowIso})
    RETURNING id, role, name, email
  `;
  const [m2] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, created_at, updated_at)
    VALUES (${`R0951_${runId}_Mgr2`}, ${`r0951_m2_${runId}@test.local`}, ${pwHash}, 'SALES_MANAGER', 1, true, false, ${nowIso}, ${nowIso})
    RETURNING id, role, name, email
  `;
  const [m1b] = await sql`
    INSERT INTO public.users (name, email, password_hash, role, is_active, is_sales_rep, all_projects_access, created_at, updated_at)
    VALUES (${`R0951_${runId}_Mgr1B`}, ${`r0951_m1b_${runId}@test.local`}, ${pwHash}, 'SALES_MANAGER', 1, true, false, ${nowIso}, ${nowIso})
    RETURNING id, role, name, email
  `;
  tracker.userIds.push(Number(adm.id), Number(m1.id), Number(m2.id), Number(m1b.id));

  await sql`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (${m1.id}, ${p1.id}, true)`;
  await sql`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (${m1b.id}, ${p1.id}, true)`;
  await sql`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (${m2.id}, ${p2.id}, true)`;

  const [desk] = await sql`
    INSERT INTO public.dictionaries (type, name, code, is_active)
    VALUES ('CASH_DESK', ${`R0951_${runId}_Desk`}, ${`R51D_${runId}`}, true)
    RETURNING id
  `;
  tracker.dictionaryIds.push(desk.id);

  await sql`
    INSERT INTO public.crm_document_settings (id, data)
    VALUES (1, '{"reservation_days": 3, "max_discount_percent": 100}'::jsonb)
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO public.user_cash_desk_access (user_id, cash_desk_id, can_view, can_create_income)
    VALUES (${m1.id}, ${desk.id}, true, true)
    ON CONFLICT (user_id, cash_desk_id) DO UPDATE SET can_view = true, can_create_income = true
  `;

  const signToken = (u) => jwt.sign({ id: Number(u.id), userId: Number(u.id), role: u.role, name: u.name, email: u.email }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const admHeaders = { Authorization: `Bearer ${signToken(adm)}`, 'Content-Type': 'application/json' };
  const m1Headers = { Authorization: `Bearer ${signToken(m1)}`, 'Content-Type': 'application/json' };

  const apiCall = async (urlPath, headers, method = 'GET', body = null) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, data };
  };

  // --- A06: One contact across multiple projects + project access isolation ---
  const sharedPhone = `+992901${runId.slice(0, 6)}`;
  const a06L1 = await apiCall('/api/leads', admHeaders, 'POST', {
    full_name: `R0951_${runId}_CrossProj`,
    phone: sharedPhone,
    source: 'WEBSITE',
    interested_project_id: Number(p1.id),
    responsible_user_id: Number(m1.id)
  });
  const a06L2 = await apiCall('/api/leads', admHeaders, 'POST', {
    full_name: `R0951_${runId}_CrossProj`,
    phone: sharedPhone,
    source: 'WEBSITE',
    interested_project_id: Number(p2.id),
    responsible_user_id: Number(m2.id)
  });
  assert.equal(a06L1.status, 201);
  assert.equal(a06L2.status, 201);
  const leadA06_1 = a06L1.data.data.lead;
  const leadA06_2 = a06L2.data.data.lead;
  tracker.leadIds.push(Number(leadA06_1.id), Number(leadA06_2.id));
  if (leadA06_1.contact_id) tracker.contactIds.push(Number(leadA06_1.contact_id));
  assert.ok(Number(leadA06_1.contact_id) > 0, 'A06: contact_id must be created');
  assert.equal(Number(leadA06_1.contact_id), Number(leadA06_2.contact_id), 'A06: same phone across projects links to same contact');

  const m1OwnGet = await apiCall(`/api/leads/${leadA06_1.id}`, m1Headers);
  const m1OtherProjGet = await apiCall(`/api/leads/${leadA06_2.id}`, m1Headers);
  assert.equal(m1OwnGet.status, 200, 'A06: M1 must read P1 lead');
  assert.ok([403, 404].includes(m1OtherProjGet.status), `A06: M1 must NOT read P2 lead, got ${m1OtherProjGet.status}`);

  // --- A07: Same full_name, different phones (namesakes must NOT auto-merge) ---
  const sameName = `Алиев Рустам ${runId}`;
  const a07L1 = await apiCall('/api/leads', admHeaders, 'POST', {
    full_name: sameName,
    phone: `+992902${runId.slice(0, 6)}`,
    source: 'PHONE',
    interested_project_id: Number(p1.id),
    responsible_user_id: Number(m1.id)
  });
  const a07L2 = await apiCall('/api/leads', admHeaders, 'POST', {
    full_name: sameName,
    phone: `+992903${runId.slice(0, 6)}`,
    source: 'PHONE',
    interested_project_id: Number(p1.id),
    responsible_user_id: Number(m1.id)
  });
  assert.equal(a07L1.status, 201);
  assert.equal(a07L2.status, 201);
  const leadA07_1 = a07L1.data.data.lead;
  const leadA07_2 = a07L2.data.data.lead;
  tracker.leadIds.push(Number(leadA07_1.id), Number(leadA07_2.id));
  tracker.contactIds.push(Number(leadA07_1.contact_id), Number(leadA07_2.contact_id));
  assert.notEqual(Number(leadA07_1.contact_id), Number(leadA07_2.contact_id), 'A07: namesakes with different phones must stay separate contacts');

  // --- A39: Automated tasks / system notes excluded from manager first-response analytics ---
  const a39CreatedAt = new Date(Date.now() - 3600_000).toISOString();
  const [a39Lead] = await sql`
    INSERT INTO public.leads (full_name, phone, source, status, stage, interested_project_id, responsible_user_id, created_at, updated_at)
    VALUES (${`R0951_${runId}_AutoExcl`}, ${`+992904${runId.slice(0, 6)}`}, 'WEBSITE', 'NEW', 'NEW', ${p1.id}, ${m1.id}, ${a39CreatedAt}, ${a39CreatedAt})
    RETURNING id
  `;
  tracker.leadIds.push(Number(a39Lead.id));
  await sql`
    INSERT INTO public.tasks (lead_id, assigned_user_id, created_by, rule_key, event_ref, type, title, due_date, status, created_at, updated_at)
    VALUES (${a39Lead.id}, ${m1.id}, NULL, 'rule_auto', ${`ev_${runId}`}, 'CALL', 'Auto SLA Task', ${nowIso.slice(0, 10)}, 'OPEN', ${nowIso}, ${nowIso})
  `;
  await sql`
    INSERT INTO public.lead_communications (lead_id, actor_user_id, channel, direction, event_type, is_manual, project_id, outcome, notes, idempotency_key, created_at)
    VALUES (${a39Lead.id}, NULL, 'NOTE', 'INTERNAL', 'SYSTEM_NOTE', false, ${p1.id}, 'SYSTEM_NOTE', 'Automated system note', ${`r0951_sys_${runId}`}, ${nowIso})
  `;
  const perfBeforeManual = await apiCall(`/api/leads/performance?projectId=${p1.id}&managerId=${m1.id}`, admHeaders);
  assert.equal(perfBeforeManual.status, 200);
  const m1RowBefore = (perfBeforeManual.data?.data?.managers || []).find((r) => Number(r.id) === Number(m1.id));
  assert.ok(m1RowBefore, `A39: manager row for M1 (${m1.id}) must exist in performance.managers`);
  assert.ok(m1RowBefore.kpi && Object.prototype.hasOwnProperty.call(m1RowBefore.kpi, 'firstResponseCount'), 'A39: kpi.firstResponseCount field must be present');
  assert.ok(typeof m1RowBefore.kpi.firstResponseCount === 'number' && Number.isFinite(m1RowBefore.kpi.firstResponseCount), 'A39: kpi.firstResponseCount must be a finite number');
  const firstResponseCountBefore = m1RowBefore.kpi.firstResponseCount;
  assert.equal(firstResponseCountBefore, 0, `A39: automated task/system note must NOT count as first response (got ${firstResponseCountBefore})`);

  // Add confirmed human communication by M1 via real API
  const commRes = await apiCall(`/api/leads/${a39Lead.id}/communications`, m1Headers, 'POST', {
    channel: 'PHONE',
    direction: 'OUTBOUND',
    event_type: 'CONNECTED_CALL',
    outcome: 'CONNECTED',
    notes: 'R09.5.2 confirmed human response by M1'
  });
  assert.equal(commRes.status, 200, `A39: POST /api/leads/:id/communications failed: ${JSON.stringify(commRes.data)}`);

  const perfAfterManual = await apiCall(`/api/leads/performance?projectId=${p1.id}&managerId=${m1.id}`, admHeaders);
  assert.equal(perfAfterManual.status, 200);
  const m1RowAfter = (perfAfterManual.data?.data?.managers || []).find((r) => Number(r.id) === Number(m1.id));
  assert.ok(m1RowAfter, `A39: manager row for M1 (${m1.id}) must exist after human communication`);
  assert.ok(m1RowAfter.kpi && Object.prototype.hasOwnProperty.call(m1RowAfter.kpi, 'firstResponseCount'), 'A39: kpi.firstResponseCount field must be present after human communication');
  assert.ok(typeof m1RowAfter.kpi.firstResponseCount === 'number' && Number.isFinite(m1RowAfter.kpi.firstResponseCount), 'A39: kpi.firstResponseCount must be a finite number after human communication');
  const firstResponseCountAfter = m1RowAfter.kpi.firstResponseCount;
  assert.equal(firstResponseCountAfter, 1, `A39: confirmed human communication by M1 must set firstResponseCount = 1 (got ${firstResponseCountAfter})`);

  const perfAllAfterManual = await apiCall(`/api/leads/performance?projectId=${p1.id}`, admHeaders);
  assert.equal(perfAllAfterManual.status, 200);
  const m1bRowAfter = (perfAllAfterManual.data?.data?.managers || []).find((r) => Number(r.id) === Number(m1b.id));
  assert.ok(m1bRowAfter && typeof m1bRowAfter.kpi?.firstResponseCount === 'number', 'A39: manager row for M1B must exist with numeric firstResponseCount');
  const otherManagerFirstResponseCountAfter = m1bRowAfter.kpi.firstResponseCount;
  assert.equal(otherManagerFirstResponseCountAfter, 0, `A39: human response by M1 must NOT be attributed to M1B (got ${otherManagerFirstResponseCountAfter})`);

  // --- A41: Historical seller preserved in deals & performance analytics after lead reassignment ---
  const a41LeadRes = await apiCall('/api/leads', admHeaders, 'POST', {
    full_name: `R0951_${runId}_HistSeller`,
    phone: `+992905${runId.slice(0, 6)}`,
    source: 'WEBSITE',
    interested_project_id: Number(p1.id),
    responsible_user_id: Number(m1.id)
  });
  assert.equal(a41LeadRes.status, 201);
  const a41Lead = a41LeadRes.data.data.lead;
  tracker.leadIds.push(Number(a41Lead.id));
  if (a41Lead.contact_id) tracker.contactIds.push(Number(a41Lead.contact_id));

  // --- A50 + A41: Create SIGNED installment deal with initial payment & cash desk via real POST /api/deals ---
  const schedulesPayload = [1, 2, 3, 4].map((n) => ({
    due_date: new Date(Date.now() + n * 30 * 86400000).toISOString().slice(0, 10),
    amount_minor: 10000000
  }));
  const dealRes = await apiCall('/api/deals', m1Headers, 'POST', {
    lead_id: Number(a41Lead.id),
    unit_id: Number(u1.id),
    responsible_user_id: Number(m1.id),
    status: 'SIGNED',
    payment_type: 'INSTALLMENT',
    currency: 'TJS',
    base_price_minor: 50000000,
    discount_minor: 0,
    final_price_minor: 50000000,
    down_payment_minor: 10000000,
    installment_months: 4,
    payment_day: 15,
    deal_date: nowIso.slice(0, 10),
    schedules: schedulesPayload,
    record_initial_payment: true,
    initial_payment_cash_desk_id: desk.id
  });
  assert.equal(dealRes.status, 201, `A50: POST /api/deals failed: ${JSON.stringify(dealRes.data)}`);
  const createdDeal = dealRes.data.data.deal;
  tracker.dealIds.push(Number(createdDeal.id));

  // Verify A50 guard invariants on DB & API
  const [unitAfterDeal] = await sql`SELECT status FROM public.units WHERE id = ${u1.id}`;
  assert.equal(unitAfterDeal.status, 'SOLD', 'A50: unit must become SOLD');
  const schedRows = await sql`SELECT amount_minor FROM public.deal_payment_schedules WHERE deal_id = ${createdDeal.id}`;
  assert.equal(schedRows.length, 4, 'A50: 4 installment schedule rows must exist');
  assert.equal(schedRows.reduce((s, r) => s + Number(r.amount_minor), 0), 40000000, 'A50: schedule sum must equal remaining balance');
  const payRows = await sql`SELECT amount_minor, cash_desk_id, status FROM public.payments WHERE deal_id = ${createdDeal.id}`;
  assert.equal(payRows.length, 1, 'A50: initial payment must be created');
  assert.equal(Number(payRows[0].amount_minor), 10000000);
  assert.equal(payRows[0].cash_desk_id, desk.id);

  const dealGetRes = await apiCall(`/api/deals/${createdDeal.id}`, admHeaders);
  assert.equal(dealGetRes.status, 200, 'A50: GET /api/deals/:id must return 200');

  // Double-sale protection on SOLD unit
  const doubleSaleRes = await apiCall('/api/deals', admHeaders, 'POST', {
    lead_id: Number(leadA07_1.id),
    unit_id: Number(u1.id),
    status: 'SIGNED',
    payment_type: 'FULL_PAYMENT',
    currency: 'TJS',
    final_price_minor: 50000000
  });
  assert.ok([400, 409].includes(doubleSaleRes.status), `A50: double-sale on SOLD unit must fail, got ${doubleSaleRes.status}`);

  // Missing cash desk on initial payment must fail
  const noDeskRes = await apiCall('/api/deals', admHeaders, 'POST', {
    lead_id: Number(leadA07_2.id),
    unit_id: Number(u2.id),
    status: 'SIGNED',
    payment_type: 'INSTALLMENT',
    currency: 'TJS',
    final_price_minor: 50000000,
    down_payment_minor: 10000000,
    installment_months: 2,
    record_initial_payment: true
  });
  assert.equal(noDeskRes.status, 400, `A50: initial payment without cash desk must return 400, got ${noDeskRes.status}`);

  // Now complete A41: reassign lead a41Lead from historical seller (m1) to m1b (same project P1), verify deal & performance still credit m1 (not m1b)
  const reassignRes = await apiCall(`/api/leads/${a41Lead.id}/assign`, admHeaders, 'PATCH', {
    responsible_user_id: Number(m1b.id),
    reason: 'A41 post-sale reassignment'
  });
  assert.equal(reassignRes.status, 200, `A41: reassign failed: ${JSON.stringify(reassignRes.data)}`);
  const [dealAfterReassign] = await sql`SELECT responsible_user_id FROM public.deals WHERE id = ${createdDeal.id}`;
  assert.equal(Number(dealAfterReassign.responsible_user_id), Number(m1.id), 'A41: deal seller must remain historical seller (m1)');
  const perfSellerAfterReassign = await apiCall(`/api/leads/performance?projectId=${p1.id}&managerId=${m1.id}`, admHeaders);
  assert.equal(perfSellerAfterReassign.status, 200);
  const sellerDealsAfterReassign = Number(perfSellerAfterReassign.data?.data?.summary?.signedDealsCount ?? 0);
  assert.equal(sellerDealsAfterReassign, 1, `A41: historical seller (m1) must still be credited with 1 signed deal after reassignment, got ${sellerDealsAfterReassign}`);
  const perfNewMgrAfterReassign = await apiCall(`/api/leads/performance?projectId=${p1.id}&managerId=${m1b.id}`, admHeaders);
  assert.equal(perfNewMgrAfterReassign.status, 200);
  const newMgrDealsAfterReassign = Number(perfNewMgrAfterReassign.data?.data?.summary?.signedDealsCount ?? 0);
  assert.equal(newMgrDealsAfterReassign, 0, `A41: new lead manager (m1b) must NOT steal historical signed deal, got ${newMgrDealsAfterReassign}`);

  // --- A43: KPI, drilldown, and Excel export convergence ---
  const perfRes = await apiCall(`/api/leads/performance?projectId=${p1.id}`, admHeaders);
  assert.equal(perfRes.status, 200);
  const perfData = perfRes.data.data;
  const kpiDealsCount = Number(perfData.summary?.signedDealsCount ?? 0);
  const kpiNewLeads = Number(perfData.summary?.newLeadsPeriod ?? 0);
  const kpiSalesVolume = Number(perfData.summary?.salesVolume ?? 0);
  assert.ok(kpiNewLeads >= 4, `A43: expected >= 4 newLeadsPeriod in P1, got ${kpiNewLeads}`);
  assert.equal(kpiDealsCount, 1, `A43: expected 1 signed deal in P1, got ${kpiDealsCount}`);

  const drillLeadsRes = await apiCall(
    `/api/leads/performance/drilldown?projectId=${p1.id}&metric=newLeads&expectedSnapshotHash=${encodeURIComponent(perfData.dataVersionHash || '')}`,
    admHeaders
  );
  assert.equal(drillLeadsRes.status, 200, `A43: drilldown(newLeads) failed: ${JSON.stringify(drillLeadsRes.data)}`);
  const drillNewLeadsTotal = Number(drillLeadsRes.data?.data?.total ?? drillLeadsRes.data?.data?.items?.length ?? 0);
  assert.equal(drillNewLeadsTotal, kpiNewLeads, `A43: drilldown newLeads (${drillNewLeadsTotal}) must match KPI newLeadsPeriod (${kpiNewLeads})`);

  const drillDealsRes = await apiCall(
    `/api/leads/performance/drilldown?projectId=${p1.id}&metric=signedDeals&expectedSnapshotHash=${encodeURIComponent(perfData.dataVersionHash || '')}`,
    admHeaders
  );
  assert.equal(drillDealsRes.status, 200, `A43: drilldown(signedDeals) failed: ${JSON.stringify(drillDealsRes.data)}`);
  const drillDealsTotal = Number(drillDealsRes.data?.data?.total ?? drillDealsRes.data?.data?.items?.length ?? 0);
  assert.equal(drillDealsTotal, kpiDealsCount, `A43: drilldown signedDeals (${drillDealsTotal}) must match KPI signedDealsCount (${kpiDealsCount})`);

  const xlsxRes = await apiCall(`/api/leads/performance/export.xlsx?projectId=${p1.id}`, admHeaders);
  assert.equal(xlsxRes.status, 200, 'A43: export.xlsx must return 200');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxRes.data);
  assert.ok(wb.worksheets.length >= 1, 'A43: Excel workbook must contain at least 1 sheet');
  const summarySheet = wb.worksheets[0];
  const excelRows = [];
  summarySheet.eachRow((row) => excelRows.push(row.values));
  const findExcelMetric = (label) => {
    const r = excelRows.find((vals) => String(vals?.[1] || '').includes(label));
    return r ? Number(r[2]) : null;
  };
  assert.equal(findExcelMetric('Новые лиды за период'), kpiNewLeads, 'A43: Excel newLeadsPeriod must match KPI');
  assert.equal(findExcelMetric('Подписанные договоры (SIGNED)'), kpiDealsCount, 'A43: Excel signedDealsCount must match KPI');
  assert.equal(findExcelMetric('Объём продаж (SIGNED)'), kpiSalesVolume, 'A43: Excel salesVolume must match KPI');
  const summaryText = wb.worksheets.map((ws) => ws.getSheetValues().flat().join(' ')).join(' ');
  assert.ok(summaryText.includes(m1.name), 'A43: Excel export must contain manager M1');

  const result = {
    status: 'PASS',
    runId,
    scenarios: {
      A06_crossProjectContactAndIsolation: 'PASS',
      A07_namesakesSeparateContacts: 'PASS',
      A39_autoActionsExcludedFromFirstResponse: {
        status: 'PASS',
        managerId: Number(m1.id),
        otherManagerId: Number(m1b.id),
        firstResponseCountBefore,
        firstResponseCountAfter,
        otherManagerFirstResponseCountAfter
      },
      A41_historicalSellerPreservedAfterReassign: 'PASS',
      A43_kpiDrilldownExcelConvergence: {
        status: 'PASS',
        kpiNewLeads,
        drillNewLeadsTotal,
        kpiDealsCount,
        drillDealsTotal,
        kpiSalesVolume,
        excelSheets: wb.worksheets.length
      },
      A50_dealsSchedulesPaymentsCashDesksGuards: {
        status: 'PASS',
        dealId: Number(createdDeal.id),
        schedulesCount: schedRows.length,
        paymentAmountMinor: Number(payRows[0].amount_minor),
        doubleSaleRejectedStatus: doubleSaleRes.status,
        missingCashDeskRejectedStatus: noDeskRes.status
      }
    }
  };

  if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (server) await new Promise((r) => server.close(r));
  const cleanErrors = [];
  const runClean = async (label, fn) => {
    try { await fn(); } catch (e) { cleanErrors.push(`${label}: ${e.message}`); }
  };
  if (tracker.leadIds.length) {
    await runClean('del_notif', () => sql`DELETE FROM public.user_notifications WHERE entity_type = 'lead' AND entity_id = ANY(${tracker.leadIds})`);
    await runClean('del_outbox', () => sql`DELETE FROM public.crm_event_outbox WHERE aggregate_type = 'lead' AND aggregate_id = ANY(${tracker.leadIds.map(String)})`);
    await runClean('del_tasks', () => sql`DELETE FROM public.tasks WHERE lead_id = ANY(${tracker.leadIds})`);
    await runClean('del_comm', () => sql`DELETE FROM public.lead_communications WHERE lead_id = ANY(${tracker.leadIds})`);
    await runClean('del_ah', () => sql`DELETE FROM public.lead_assignment_history WHERE lead_id = ANY(${tracker.leadIds})`);
    await runClean('del_sh', () => sql`DELETE FROM public.lead_stage_history WHERE lead_id = ANY(${tracker.leadIds})`);
  }
  if (tracker.dealIds.length) {
    await runClean('del_pmts_deals', () => sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = 'replica'");
      await tx`DELETE FROM public.payments WHERE deal_id = ANY(${tracker.dealIds})`;
      await tx`DELETE FROM public.deal_payment_schedules WHERE deal_id = ANY(${tracker.dealIds})`;
      await tx`DELETE FROM public.deals WHERE id = ANY(${tracker.dealIds})`;
    }));
  }
  if (tracker.leadIds.length) {
    await runClean('del_leads', () => sql`DELETE FROM public.leads WHERE id = ANY(${tracker.leadIds})`);
  }
  if (tracker.contactIds.length) {
    await runClean('del_contacts', () => sql`DELETE FROM public.contacts WHERE id = ANY(${tracker.contactIds})`);
  }
  if (tracker.unitIds.length) await runClean('del_units', () => sql`DELETE FROM public.units WHERE id = ANY(${tracker.unitIds})`);
  if (tracker.floorIds.length) await runClean('del_floors', () => sql`DELETE FROM public.floors WHERE id = ANY(${tracker.floorIds})`);
  if (tracker.sectionIds.length) await runClean('del_secs', () => sql`DELETE FROM public.sections WHERE id = ANY(${tracker.sectionIds})`);
  if (tracker.buildingIds.length) await runClean('del_bldgs', () => sql`DELETE FROM public.buildings WHERE id = ANY(${tracker.buildingIds})`);
  if (tracker.userIds.length) {
    await runClean('del_ucda', () => sql`DELETE FROM public.user_cash_desk_access WHERE user_id = ANY(${tracker.userIds})`);
    await runClean('del_upa', () => sql`DELETE FROM public.user_project_access WHERE user_id = ANY(${tracker.userIds})`);
    await runClean('del_users', () => sql`DELETE FROM public.users WHERE id = ANY(${tracker.userIds})`);
  }
  if (tracker.dictionaryIds.length) await runClean('del_dict', () => sql`DELETE FROM public.dictionaries WHERE id = ANY(${tracker.dictionaryIds})`);
  if (tracker.projectIds.length) await runClean('del_proj', () => sql`DELETE FROM public.projects WHERE id = ANY(${tracker.projectIds})`);
  await sql.end({ timeout: 5 }).catch((e) => cleanErrors.push(`sql_end: ${e.message}`));
  if (cleanErrors.length > 0) {
    console.error(JSON.stringify({ status: 'FAIL', reason: 'CLEANUP_ERRORS', cleanErrors }));
    process.exitCode = 1;
  }
}
