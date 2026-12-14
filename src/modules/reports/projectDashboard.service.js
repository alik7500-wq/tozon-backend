import { getDB, getServiceDB } from '../../db/connection.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { getBusinessDate } from '../../utils/businessTime.js';

const getSecureDB = () => {
  try {
    const sdb = getServiceDB();
    if (sdb) return sdb;
  } catch {}
  return getDB();
};

const PAGE = 1000;
const DEFAULT_PROJECT_ID = 3; // ЖК TOZON PLAZA
const ACTIVE_DEAL = 'SIGNED';

async function fetchAll(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1);
    if (error) throw new AppError(`Ошибка загрузки данных дашборда: ${error.message}`, 500);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

const chunk = (arr, size = 200) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const minorToUsd = (n) => (Number(n) || 0) / 100;

export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function quarterKey(iso) {
  const y = iso.slice(0, 4);
  const q = Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1;
  return `${y}-Q${q}`;
}

/** USD value of a payment row; TJS rows without amount_usd are skipped. */
export function paymentUsd(p) {
  if (p.amount_usd != null) return Number(p.amount_usd);
  if ((p.currency || 'USD') === 'USD') return minorToUsd(p.amount_minor);
  return 0;
}


/**
 * Plan vs actual customer receipts by month, with the customers who paid less than planned.
 * Plan = payment schedule items by due_date + the part of the price not covered by the schedule
 * (down payment, or the full price for FULL deals) in the month of the contract date.
 * Actual = active payments by payment_date (the same numbers as receivedByMonth).
 * Only months up to the current one are returned.
 */
export function buildPaymentsPlanFact({ signed, unitById, payments, schedules, today }) {
  const curMonth = today.slice(0, 7);
  const dealById = new Map(signed.map((d) => [d.id, d]));
  const sch = schedules.filter((s) => dealById.has(s.deal_id) && s.status !== 'CANCELLED');
  const schByDeal = new Map();
  for (const s of sch) {
    if (!schByDeal.has(s.deal_id)) schByDeal.set(s.deal_id, []);
    schByDeal.get(s.deal_id).push(s);
  }

  // plan items: { dealId, month, date, usd }
  const planItems = [];
  for (const d of signed) {
    const items = schByDeal.get(d.id) || [];
    for (const s of items) {
      const date = String(s.due_date || '').slice(0, 10);
      if (!date) continue;
      planItems.push({ dealId: d.id, month: date.slice(0, 7), date, usd: minorToUsd(s.amount_minor) });
    }
    const scheduledMinor = items.reduce((acc, s) => acc + (Number(s.amount_minor) || 0), 0);
    const upfrontMinor = (Number(d.final_price_minor) || 0) - scheduledMinor;
    const date = String(d.deal_date || d.signed_at || '').slice(0, 10);
    if (upfrontMinor > 0 && date) {
      planItems.push({ dealId: d.id, month: date.slice(0, 7), date, usd: minorToUsd(upfrontMinor), upfront: true });
    }
  }

  const key = (dealId, month) => `${dealId}|${month}`;
  const cell = new Map(); // dealId|month -> { plan, fact, dates: [] }
  const getCell = (dealId, month) => {
    const k = key(dealId, month);
    if (!cell.has(k)) cell.set(k, { dealId, month, plan: 0, fact: 0, dates: [] });
    return cell.get(k);
  };
  for (const it of planItems) {
    const c = getCell(it.dealId, it.month);
    c.plan += it.usd;
    c.dates.push(it.date);
  }
  const paidTotal = new Map();
  for (const p of payments) {
    if (!dealById.has(p.deal_id)) continue;
    const usd = paymentUsd(p);
    paidTotal.set(p.deal_id, (paidTotal.get(p.deal_id) || 0) + usd);
    const m = String(p.payment_date || '').slice(0, 7);
    if (!m) continue;
    getCell(p.deal_id, m).fact += usd;
  }

  // debt today per deal: everything due before today minus everything paid
  const dueBeforeToday = new Map();
  for (const it of planItems) {
    if (it.date < today) dueBeforeToday.set(it.dealId, (dueBeforeToday.get(it.dealId) || 0) + it.usd);
  }
  const debtNow = (dealId) => Math.max(0, (dueBeforeToday.get(dealId) || 0) - (paidTotal.get(dealId) || 0));

  const months = new Map();
  for (const c of cell.values()) {
    if (c.month > curMonth) continue;
    const m = months.get(c.month) || { month: c.month, planUsd: 0, factUsd: 0, shortfall: [] };
    m.planUsd += c.plan;
    m.factUsd += c.fact;
    const short = c.plan - c.fact;
    if (c.plan > 0 && short >= 0.5) {
      const d = dealById.get(c.dealId);
      const u = unitById.get(d.unit_id);
      const dates = [...new Set(c.dates)].sort();
      m.shortfall.push({
        dealId: d.id,
        contractNumber: d.contract_number || null,
        clientName: d.leads?.full_name || d.client_name || null,
        block: u?.blockName || null,
        unitNumber: u?.unit_number ?? null,
        dueDates: dates,
        notYetDue: dates.every((x) => x >= today),
        planUsd: round2(c.plan),
        factUsd: round2(c.fact),
        shortUsd: round2(short),
        debtNowUsd: round2(debtNow(d.id)),
      });
    }
    months.set(c.month, m);
  }

  return [...months.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      planUsd: round2(m.planUsd),
      factUsd: round2(m.factUsd),
      deviationUsd: round2(m.factUsd - m.planUsd),
      isCurrentMonth: m.month === curMonth,
      shortfallCount: m.shortfall.length,
      shortfallUsd: round2(m.shortfall.reduce((acc, r) => acc + r.shortUsd, 0)),
      shortfall: m.shortfall.sort((a, b) => b.shortUsd - a.shortUsd),
    }));
}

/**
 * Pure aggregation, kept separate so it can be tested without a database.
 */
export function buildProjectDashboard({ units, deals, payments, schedules, today }) {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const signed = deals.filter((d) => d.status === ACTIVE_DEAL);
  const reserved = deals.filter((d) => d.status === 'RESERVED');
  const cancelled = deals.filter((d) => d.status === 'CANCELLED');
  const signedIds = new Set(signed.map((d) => d.id));

  const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0);

  // Sales by month (by contract date deal_date; signed_at is when the deal was entered into the CRM)
  const byMonth = new Map();
  for (const d of signed) {
    const m = String(d.deal_date || d.signed_at || '').slice(0, 7);
    if (!m) continue;
    const area = (unitById.get(d.unit_id)?.area_m2_x100 || 0) / 100;
    const cur = byMonth.get(m) || { month: m, count: 0, amountUsd: 0, areaM2: 0 };
    cur.count += 1;
    cur.amountUsd += minorToUsd(d.final_price_minor);
    cur.areaM2 += area;
    byMonth.set(m, cur);
  }
  const salesByMonth = [...byMonth.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((r) => ({
      ...r,
      amountUsd: round2(r.amountUsd),
      areaM2: round2(r.areaM2),
      pricePerM2Usd: r.areaM2 ? Math.round(r.amountUsd / r.areaM2) : null,
    }));

  // Units by block and status: apartments at the top level, parking and commercial separately
  const unitGroup = (u) => (u.unit_kind === 'PARKING' ? 'parking' : u.unit_kind === 'COMMERCIAL' ? 'commercial' : 'apartments');
  const emptyStats = () => ({ total: 0, SOLD: 0, RESERVED: 0, AVAILABLE: 0, BLOCKED: 0, soldAreaM2: 0, availableAreaM2: 0, totalAreaM2: 0 });
  const addUnit = (st, u) => {
    const area = (u.area_m2_x100 || 0) / 100;
    st.total += 1;
    st[u.status] = (st[u.status] || 0) + 1;
    st.totalAreaM2 += area;
    if (u.status === 'SOLD') st.soldAreaM2 += area;
    if (u.status === 'AVAILABLE') st.availableAreaM2 += area;
  };
  const roundStats = (st) => ({ ...st, soldAreaM2: round2(st.soldAreaM2), availableAreaM2: round2(st.availableAreaM2), totalAreaM2: round2(st.totalAreaM2) });
  const blocks = new Map();
  for (const u of units) {
    const key = u.blockName || '—';
    const b = blocks.get(key) || { block: key, apartments: emptyStats(), parking: emptyStats(), commercial: emptyStats() };
    addUnit(b[unitGroup(u)], u);
    blocks.set(key, b);
  }
  const unitsByBlock = [...blocks.values()]
    .sort((a, b) => a.block.localeCompare(b.block, 'ru'))
    .map((b) => ({
      block: b.block,
      ...roundStats(b.apartments),
      parking: roundStats(b.parking),
      commercial: roundStats(b.commercial),
    }));

  const countBy = (rows, f) => {
    const m = {};
    for (const r of rows) {
      const k = f(r) || 'UNSPECIFIED';
      m[k] = (m[k] || 0) + 1;
    }
    return m;
  };
  const openDeals = [...signed, ...reserved];

  // Payments received
  const activePayments = payments.filter((p) => signedIds.has(p.deal_id) && p.status !== 'VOIDED');
  const recvMonth = new Map();
  for (const p of activePayments) {
    const m = String(p.payment_date || '').slice(0, 7);
    if (!m) continue;
    recvMonth.set(m, (recvMonth.get(m) || 0) + paymentUsd(p));
  }
  const receivedByMonth = [...recvMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, usd]) => ({ month, amountUsd: round2(usd) }));
  const receivedUsd = sum(activePayments, paymentUsd);

  const paymentsPlanFact = buildPaymentsPlanFact({ signed, unitById, payments: activePayments, schedules, today });
  const contractsUsd = sum(signed, (d) => minorToUsd(d.final_price_minor));

  // Schedules
  const sch = schedules.filter((s) => signedIds.has(s.deal_id) && s.status !== 'CANCELLED');
  const open = (s) => (Number(s.paid_amount_minor) || 0) < (Number(s.amount_minor) || 0);
  const rest = (s) => minorToUsd((Number(s.amount_minor) || 0) - (Number(s.paid_amount_minor) || 0));
  const overdue = sch.filter((s) => open(s) && String(s.due_date) < today);
  const in30End = addDays(today, 30);
  const next30 = sch.filter((s) => open(s) && String(s.due_date) >= today && String(s.due_date) < in30End);
  const future = sch.filter((s) => open(s) && String(s.due_date) >= today);
  const futQ = new Map();
  for (const s of future) {
    const q = quarterKey(String(s.due_date));
    futQ.set(q, (futQ.get(q) || 0) + rest(s));
  }

  return {
    asOf: today,
    kpi: {
      signedCount: signed.length,
      contractsUsd: round2(contractsUsd),
      receivedUsd: round2(receivedUsd),
      receivedPercent: contractsUsd ? Math.round((receivedUsd / contractsUsd) * 1000) / 10 : 0,
      overdueUsd: round2(sum(overdue, rest)),
      overdueDeals: new Set(overdue.map((s) => s.deal_id)).size,
      overduePayments: overdue.length,
      next30Usd: round2(sum(next30, rest)),
      next30Payments: next30.length,
      next30End: addDays(today, 29),
      reservedCount: reserved.length,
      reservedUsd: round2(sum(reserved, (d) => minorToUsd(d.final_price_minor))),
      cancelledCount: cancelled.length,
      cancelledUsd: round2(sum(cancelled, (d) => minorToUsd(d.final_price_minor))),
      futureUsd: round2(sum(future, rest)),
    },
    salesByMonth,
    unitsByBlock,
    paymentTypes: countBy(openDeals, (d) => d.payment_type),
    salesSources: countBy(openDeals, (d) => d.sales_source),
    receivedByMonth,
    paymentsPlanFact,
    futureByQuarter: [...futQ.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([quarter, usd]) => ({ quarter, amountUsd: round2(usd) })),
  };
}

export class ProjectDashboardService {
  static checkAccess(user) {
    if (!user) throw new AppError('Пользователь не авторизован', 401);
    if (!['ADMIN', 'DIRECTOR'].includes(user.role)) {
      throw new AppError('Дашборд проекта доступен только руководителю', 403);
    }
  }

  static async getProjectDashboard(query = {}, user) {
    this.checkAccess(user);
    const db = getSecureDB();
    const projectId = Number(query.projectId) || DEFAULT_PROJECT_ID;
    const today = getBusinessDate();

    const { data: project, error: pErr } = await db
      .from('projects').select('id, name').eq('id', projectId).maybeSingle();
    if (pErr) throw new AppError('Ошибка загрузки проекта', 500);
    if (!project) throw new AppError('Проект не найден', 404);

    const rawUnits = await fetchAll(() => db
      .from('units')
      .select('id, status, unit_kind, unit_number, area_m2_x100, floors!inner(sections!inner(buildings!inner(id, name, project_id)))')
      .is('archived_at', null)
      .eq('floors.sections.buildings.project_id', projectId)
      .order('id'));
    const units = rawUnits.map((u) => ({
      id: u.id,
      status: u.status,
      unit_kind: u.unit_kind,
      unit_number: u.unit_number,
      area_m2_x100: u.area_m2_x100,
      blockName: u.floors?.sections?.buildings?.name,
    }));
    const unitIds = units.map((u) => u.id);

    const deals = [];
    for (const ids of chunk(unitIds)) {
      deals.push(...await fetchAll(() => db
        .from('deals')
        .select('id, unit_id, status, payment_type, sales_source, final_price_minor, deal_date, signed_at, contract_number, leads ( full_name )')
        .in('unit_id', ids)
        .order('id')));
    }
    const dealIds = deals.filter((d) => d.status === ACTIVE_DEAL).map((d) => d.id);

    const payments = [];
    const schedules = [];
    for (const ids of chunk(dealIds)) {
      payments.push(...await fetchAll(() => db
        .from('payments')
        .select('id, deal_id, amount_minor, amount_usd, currency, payment_date, status')
        .in('deal_id', ids)
        .order('id')));
      schedules.push(...await fetchAll(() => db
        .from('deal_payment_schedules')
        .select('id, deal_id, due_date, amount_minor, paid_amount_minor, status')
        .in('deal_id', ids)
        .order('id')));
    }

    return {
      project: { id: project.id, name: project.name },
      ...buildProjectDashboard({ units, deals, payments, schedules, today }),
    };
  }
}
