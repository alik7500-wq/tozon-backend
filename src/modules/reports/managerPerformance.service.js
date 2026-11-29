import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { getDB, getServiceDB } from '../../db/connection.js';
import { parseOptionalBigInt } from '../../utils/idNormalizer.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { CANONICAL_STAGES } from '../leads/leadDomain.js';
import {
  calculateWorkingMinutes,
  formatWorkingDuration,
  getBusinessDate,
  getBusinessDateTime,
  BUSINESS_TIMEZONE
} from '../../utils/businessTime.js';

const getSecureDB = () => {
  try {
    if (typeof getServiceDB === 'function') {
      const sdb = getServiceDB();
      if (sdb) return sdb;
    }
  } catch {}
  return getDB();
};

export const LOST_REASON_LABELS = {
  PRICE: 'Высокая цена / бюджет',
  LOCATION: 'Не подошла локация / район',
  PAYMENT_TERMS: 'Не подошли условия рассрочки / ПВ',
  NO_RESPONSE: 'Клиент не выходит на связь',
  CHOSE_COMPETITOR: 'Выбрал конкурента',
  NOT_READY: 'Не готов покупать / передумал',
  OTHER: 'Другая причина'
};

const HUMAN_RESPONSE_COMM_EVENTS = new Set([
  'CONNECTED_CALL',
  'OUTBOUND_MESSAGE',
  'MEETING_DONE',
  'SHOWING_DONE'
]);

export function sanitizeCellString(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function toDushanbeStartIso(dateStr) {
  return new Date(`${dateStr}T00:00:00.000+05:00`).toISOString();
}

function toDushanbeNextDayStartIso(dateStr) {
  const startMs = new Date(`${dateStr}T00:00:00.000+05:00`).getTime();
  return new Date(startMs + 24 * 60 * 60 * 1000).toISOString();
}

function toDushanbeMonth(isoTimestamp) {
  if (!isoTimestamp) return null;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit'
  }).format(d).slice(0, 7);
}

/**
 * Linear interpolation percentile (R-7 / Excel PERCENTILE.INC) on numeric array.
 */
export function computePercentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Number(sorted[0].toFixed(1));
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  const val = sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
  return Number(val.toFixed(1));
}

/**
 * Extracts ONLY authoritative human first response (never notes/tasks/deals creation).
 * Unknown actor remains null (never credited to current lead.responsible_user_id).
 */
export function extractHumanFirstResponse(lead, leadComms = []) {
  if (!lead || !lead.created_at) return null;

  const candidates = [];

  if (lead.first_response_at) {
    candidates.push({
      ts: new Date(lead.first_response_at).getTime(),
      actorUserId: lead.first_contact_by_user_id ? Number(lead.first_contact_by_user_id) : null
    });
  }
  if (lead.first_contact_confirmed_at) {
    candidates.push({
      ts: new Date(lead.first_contact_confirmed_at).getTime(),
      actorUserId: lead.first_contact_by_user_id ? Number(lead.first_contact_by_user_id) : null
    });
  }
  if (lead.first_contact_at) {
    candidates.push({
      ts: new Date(lead.first_contact_at).getTime(),
      actorUserId: lead.first_contact_by_user_id ? Number(lead.first_contact_by_user_id) : null
    });
  }

  for (const c of leadComms) {
    if (!c || c.event_type === 'AUTO_NOTIFICATION') continue;
    if (!HUMAN_RESPONSE_COMM_EVENTS.has(c.event_type)) continue;
    if (!c.actor_user_id) continue;
    const tsVal = c.occurred_at || c.created_at;
    if (!tsVal) continue;
    candidates.push({
      ts: new Date(tsVal).getTime(),
      actorUserId: Number(c.actor_user_id)
    });
  }

  const valid = candidates.filter((c) => Number.isFinite(c.ts));
  if (valid.length === 0) return null;

  valid.sort((a, b) => a.ts - b.ts);
  const earliest = valid[0];
  const workingMinutes = calculateWorkingMinutes(lead.created_at, new Date(earliest.ts));

  return {
    respondedAt: new Date(earliest.ts).toISOString(),
    actorUserId: earliest.actorUserId,
    workingMinutes
  };
}

/**
 * Computes GAP-08 compliant task deadline timestamp (ms):
 * - exact mode (due_date_only === false && due_at != null): due_at
 * - date-only mode (due_date != null): 18:00:00 Asia/Dushanbe on due_date
 * - no deadline: null (never automatically counted as on-time!)
 */
export function resolveTaskDeadlineMs(task) {
  if (!task) return null;
  if (task.due_date_only === false && task.due_at) {
    const ms = new Date(task.due_at).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (task.due_at && task.due_date_only !== true) {
    const ms = new Date(task.due_at).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (task.due_date) {
    const ms = new Date(`${task.due_date}T18:00:00.000+05:00`).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Resolves half-open [startDate, endExclusive) date range in Asia/Dushanbe (UTC+5).
 */
export function resolveDateRange(periodKey = 'month', customStart = null, customEnd = null) {
  const todayStr = getBusinessDate();
  const [yStr, mStr, dStr] = todayStr.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);

  let startDate = toDushanbeStartIso(todayStr);
  let endDate = toDushanbeNextDayStartIso(todayStr);
  let label = 'Сегодня';

  switch (periodKey) {
    case 'today':
      startDate = toDushanbeStartIso(todayStr);
      endDate = toDushanbeNextDayStartIso(todayStr);
      label = 'Сегодня';
      break;

    case 'week': {
      const d = new Date(Date.UTC(year, month - 1, day));
      const dayOfWeek = d.getUTCDay();
      const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      d.setUTCDate(d.getUTCDate() + diffToMonday);
      const monStr = d.toISOString().split('T')[0];
      startDate = toDushanbeStartIso(monStr);
      endDate = toDushanbeNextDayStartIso(todayStr);
      label = 'Текущая неделя';
      break;
    }

    case 'month': {
      const startMonthStr = `${year}-${String(month).padStart(2, '0')}-01`;
      startDate = toDushanbeStartIso(startMonthStr);
      endDate = toDushanbeNextDayStartIso(todayStr);
      const monthNames = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
      label = `Текущий месяц (${monthNames[month - 1]} ${year})`;
      break;
    }

    case 'last_month': {
      let prevMonth = month - 1;
      let prevYear = year;
      if (prevMonth === 0) {
        prevMonth = 12;
        prevYear -= 1;
      }
      const lastDayPrev = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      const startLastStr = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
      const endLastStr = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDayPrev).padStart(2, '0')}`;
      startDate = toDushanbeStartIso(startLastStr);
      endDate = toDushanbeNextDayStartIso(endLastStr);
      const monthNames = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
      label = `Прошлый месяц (${monthNames[prevMonth - 1]} ${prevYear})`;
      break;
    }

    case 'quarter': {
      const qMonthStart = Math.floor((month - 1) / 3) * 3 + 1;
      const startQuarterStr = `${year}-${String(qMonthStart).padStart(2, '0')}-01`;
      startDate = toDushanbeStartIso(startQuarterStr);
      endDate = toDushanbeNextDayStartIso(todayStr);
      const qNum = Math.floor((month - 1) / 3) + 1;
      label = `Q${qNum} ${year}`;
      break;
    }

    case 'year':
      startDate = toDushanbeStartIso(`${year}-01-01`);
      endDate = toDushanbeNextDayStartIso(todayStr);
      label = `${year} год`;
      break;

    case 'custom':
      if (customStart && customEnd) {
        startDate = toDushanbeStartIso(customStart);
        endDate = toDushanbeNextDayStartIso(customEnd);
        label = `${customStart} — ${customEnd}`;
      } else {
        startDate = toDushanbeStartIso('2026-01-01');
        endDate = toDushanbeNextDayStartIso(todayStr);
        label = 'Все время';
      }
      break;

    case 'all':
    default:
      startDate = toDushanbeStartIso('2026-01-01');
      endDate = toDushanbeNextDayStartIso(todayStr);
      label = 'Все время';
      break;
  }

  return {
    key: periodKey,
    label,
    timezone: BUSINESS_TIMEZONE,
    intervalType: 'HALF_OPEN_[start,end)',
    startDate,
    endDate
  };
}

/**
 * Stable keyset/range pagination with explicit defensive limit error (no silent truncation).
 */
async function fetchAllRows(buildQueryFn, { pageSize = 1000, maxRows = 50000 } = {}) {
  const probe = buildQueryFn();
  if (!probe) return [];

  const supportsKeyset =
    typeof probe.gt === 'function' &&
    typeof probe.order === 'function' &&
    typeof probe.limit === 'function';

  if (supportsKeyset) {
    const all = [];
    let lastId = 0;
    while (true) {
      const remaining = maxRows - all.length;
      if (remaining <= 0) {
        // Probe for 1 more row beyond maxRows -> explicit truncation error
        const { data: extra, error: extraErr } = await buildQueryFn()
          .gt('id', lastId)
          .order('id', { ascending: true })
          .limit(1);
        if (extraErr) throw extraErr;
        if (extra && extra.length > 0) {
          throw new AppError(
            `Превышен защитный лимит выборки аналитики (${maxRows} строк); уточните период или проект`,
            413,
            'ANALYTICS_LIMIT_EXCEEDED'
          );
        }
        break;
      }

      const fetchSize = Math.min(pageSize, remaining);
      const { data, error } = await buildQueryFn()
        .gt('id', lastId)
        .order('id', { ascending: true })
        .limit(fetchSize);
      if (error) throw error;
      const chunk = data || [];
      all.push(...chunk);
      if (chunk.length < fetchSize) break;
      lastId = Number(chunk[chunk.length - 1].id);
    }
    return all.sort((a, b) => Number(a.id) - Number(b.id));
  }

  if (typeof probe.range === 'function') {
    const all = [];
    let offset = 0;
    while (true) {
      const remaining = maxRows - all.length;
      if (remaining <= 0) {
        const { data: extra, error: extraErr } = await buildQueryFn().range(offset, offset);
        if (extraErr) throw extraErr;
        if (extra && extra.length > 0) {
          throw new AppError(
            `Превышен защитный лимит выборки аналитики (${maxRows} строк); уточните период или проект`,
            413,
            'ANALYTICS_LIMIT_EXCEEDED'
          );
        }
        break;
      }

      const fetchSize = Math.min(pageSize, remaining);
      let q = buildQueryFn();
      if (typeof q.order === 'function') q = q.order('id', { ascending: true });
      const { data, error } = await q.range(offset, offset + fetchSize - 1);
      if (error) throw error;
      const chunk = data || [];
      all.push(...chunk);
      if (chunk.length < fetchSize) break;
      offset += fetchSize;
    }
    return all.sort((a, b) => Number(a.id) - Number(b.id));
  }

  const { data, error } = await probe;
  if (error) throw error;
  const rows = data || [];
  if (rows.length > maxRows) {
    throw new AppError(
      `Превышен защитный лимит выборки аналитики (${maxRows} строк); уточните период или проект`,
      413,
      'ANALYTICS_LIMIT_EXCEEDED'
    );
  }
  return [...rows].sort((a, b) => Number(a.id) - Number(b.id));
}

async function resolveAnalyticsScope(currentUser, cleanProjectId, db) {
  if (!currentUser) {
    throw new AppError('Пользователь не авторизован', 401);
  }
  if (currentUser.role === 'FINANCE_MANAGER') {
    throw new AppError('Доступ к аналитике эффективности отдела продаж запрещен', 403);
  }

  const isAdminGlobalDefault =
    currentUser.role === 'ADMIN' &&
    currentUser.all_projects_access !== false &&
    !Array.isArray(currentUser.allowed_project_ids);

  const hasAllProjects = currentUser.all_projects_access === true || isAdminGlobalDefault;

  if (hasAllProjects) {
    return { hasAllProjects: true, allowedProjectIds: null };
  }

  let allowedIds = null;
  if (Array.isArray(currentUser.allowed_project_ids)) {
    allowedIds = new Set(currentUser.allowed_project_ids.map(Number));
  } else {
    const { data: accessRows, error: accessErr } = await db
      .from('user_project_access')
      .select('project_id, can_view')
      .eq('user_id', Number(currentUser.id))
      .eq('can_view', true);

    if (accessErr) {
      throw new AppError('Не удалось проверить проектные права доступа', 500);
    }
    allowedIds = new Set((accessRows || []).map((r) => Number(r.project_id)));
  }

  if (allowedIds.size === 0) {
    throw new AppError('Нет доступа ни к одному проекту для просмотра аналитики', 403);
  }
  if (cleanProjectId && !allowedIds.has(Number(cleanProjectId))) {
    throw new AppError('Нет доступа к выбранному проекту', 403);
  }

  return { hasAllProjects: false, allowedProjectIds: allowedIds };
}

export class ManagerPerformanceService {
  static async computeAnalyticsDataset(filters = {}, currentUser) {
    const db = getSecureDB();
    const cleanProjectId = parseOptionalBigInt(filters.projectId);
    const scope = await resolveAnalyticsScope(currentUser, cleanProjectId, db);
    const maxRows = Number(filters._maxRows) > 0 ? Number(filters._maxRows) : 50000;
    const pageSize = Number(filters._pageSize) > 0 ? Number(filters._pageSize) : 1000;

    const isSalesManager = currentUser.role === 'SALES_MANAGER';
    let requestedManagerId = filters.managerId || 'ALL';
    if (isSalesManager) {
      if (
        requestedManagerId !== 'ALL' &&
        requestedManagerId !== undefined &&
        requestedManagerId !== null &&
        Number(requestedManagerId) !== Number(currentUser.id)
      ) {
        throw new AppError('Менеджер не может просматривать аналитику другого сотрудника', 403);
      }
      requestedManagerId = String(currentUser.id);
    }

    const effectiveManagerId = requestedManagerId !== 'ALL' ? Number(requestedManagerId) : null;
    const dateRange = resolveDateRange(filters.period || 'all', filters.startDate, filters.endDate);
    const startMs = new Date(dateRange.startDate).getTime();
    const endExclusiveMs = new Date(dateRange.endDate).getTime();
    const today = getBusinessDate();
    const nowMs = Date.now();

    let calculatedAtFormatted;
    try {
      const dt = getBusinessDateTime();
      calculatedAtFormatted = `${dt.dateStr} ${dt.timeStr}:00 (Asia/Dushanbe, UTC+5)`;
    } catch {
      calculatedAtFormatted = `${today} (Asia/Dushanbe)`;
    }
    const calculatedAt = new Date().toISOString();

    // 1. Fetch Users / Managers
    let rawUsers = null;
    try {
      const { data, error } = await db
        .from('users')
        .select('id, name, email, role, is_active, is_sales_rep')
        .order('id', { ascending: true });
      if (!error && data) rawUsers = data;
    } catch {}

    if (!rawUsers) {
      const { data: fbUsers, error: fbErr } = await db
        .from('users')
        .select('id, name, email, role, is_active')
        .order('id', { ascending: true });
      if (fbErr) throw fbErr;
      rawUsers = fbUsers || [];
    }

    const salesManagers = (rawUsers || []).filter((u) => {
      const isActive = u.is_active === 1 || u.is_active === true || u.is_active === '1';
      if (!isActive) return false;
      if (['ADMIN', 'DIRECTOR', 'FINANCE_MANAGER', 'WAREHOUSE_MANAGER'].includes(u.role) && !u.is_sales_rep) {
        return false;
      }
      if (u.email === 'zavsklad@tozon.crm') return false;
      if (u.is_sales_rep !== undefined && u.is_sales_rep !== null) {
        return Boolean(u.is_sales_rep === true || u.is_sales_rep === 1 || u.is_sales_rep === 'true');
      }
      return u.role === 'SALES_MANAGER';
    });

    if (effectiveManagerId !== null && !salesManagers.some((u) => Number(u.id) === effectiveManagerId)) {
      throw new AppError('Указанный менеджер не найден или неактивен', 404, 'MANAGER_NOT_FOUND');
    }

    // 2. Paginated Fetch Leads with DB-level project filtering where supported
    const rawLeads = await fetchAllRows(() => {
      let q = db
        .from('leads')
        .select(`
          id, full_name, phone, status, stage, source, responsible_user_id,
          interested_project_id, lost_reason, lost_reason_code,
          first_response_at, first_contact_confirmed_at, first_contact_at, first_contact_by_user_id,
          created_at, updated_at, archived_at,
          deals ( id, status, contract_number, final_price_minor, responsible_user_id, created_at, signed_at, cancelled_at )
        `)
        .is('archived_at', null);
      if (cleanProjectId && typeof q.eq === 'function') {
        q = q.eq('interested_project_id', cleanProjectId);
      } else if (!scope.hasAllProjects && typeof q.in === 'function') {
        q = q.in('interested_project_id', [...scope.allowedProjectIds]);
      }
      return q;
    }, { pageSize, maxRows });

    let leads = rawLeads;
    if (!scope.hasAllProjects) {
      leads = leads.filter(
        (l) => l.interested_project_id !== null && scope.allowedProjectIds.has(Number(l.interested_project_id))
      );
    }
    if (cleanProjectId) {
      leads = leads.filter((l) => Number(l.interested_project_id) === Number(cleanProjectId));
    }

    const leadIdSet = new Set(leads.map((l) => Number(l.id)));

    // 3. Paginated Fetch Deals
    const rawDeals = await fetchAllRows(() =>
      db.from('deals').select(`
        id, contract_number, lead_id, unit_id, responsible_user_id,
        status, currency, final_price_minor, deal_date, signed_at,
        cancelled_at, cancellation_reason, created_at,
        leads!lead_id ( id, full_name, interested_project_id )
      `), { pageSize, maxRows });

    let deals = rawDeals;
    if (!scope.hasAllProjects) {
      deals = deals.filter(
        (d) =>
          d.leads?.interested_project_id !== null &&
          d.leads?.interested_project_id !== undefined &&
          scope.allowedProjectIds.has(Number(d.leads.interested_project_id))
      );
    }
    if (cleanProjectId) {
      deals = deals.filter((d) => Number(d.leads?.interested_project_id) === Number(cleanProjectId));
    }

    // 4. Paginated Fetch Tasks
    const rawTasks = await fetchAllRows(() =>
      db.from('tasks').select(
        'id, lead_id, deal_id, assigned_user_id, created_by, rule_key, type, title, status, due_date, due_at, due_date_only, completed_at, created_at'
      ), { pageSize, maxRows });
    const tasks = rawTasks.filter((t) => !t.lead_id || leadIdSet.has(Number(t.lead_id)));

    // 5. Fetch lead_communications & lead_stage_history (sorted deterministically by id)
    const commsByLead = new Map();
    let commsTableAvailable = false;
    let allComms = [];
    try {
      const commsProbe = db.from('lead_communications');
      if (commsProbe && typeof commsProbe.select === 'function') {
        allComms = (await fetchAllRows(() =>
          db.from('lead_communications').select('id, lead_id, actor_user_id, channel, direction, event_type, occurred_at, created_at'),
          { pageSize, maxRows }
        )).filter((c) => leadIdSet.has(Number(c.lead_id)));
        commsTableAvailable = true;
        for (const c of allComms) {
          const k = Number(c.lead_id);
          if (!commsByLead.has(k)) commsByLead.set(k, []);
          commsByLead.get(k).push(c);
        }
      }
    } catch {}

    const stageHistoryByLead = new Map();
    let stageHistoryTableAvailable = false;
    let allHist = [];
    try {
      const histProbe = db.from('lead_stage_history');
      if (histProbe && typeof histProbe.select === 'function') {
        allHist = (await fetchAllRows(() =>
          db.from('lead_stage_history').select('id, lead_id, from_stage, to_stage, actor_user_id, created_at'),
          { pageSize, maxRows }
        )).filter((h) => leadIdSet.has(Number(h.lead_id)));
        stageHistoryTableAvailable = true;
        for (const h of allHist) {
          const k = Number(h.lead_id);
          if (!stageHistoryByLead.has(k)) stageHistoryByLead.set(k, []);
          stageHistoryByLead.get(k).push(h);
        }
      }
    } catch {}

    // 6. Fetch sales_plans
    let salesPlans = [];
    let planReadError = null;
    try {
      const plansProbe = db.from('sales_plans');
      if (plansProbe && typeof plansProbe.select === 'function') {
        const { data: pData, error: pErr } = await plansProbe.select('*');
        if (pErr) {
          planReadError = pErr.message || 'Ошибка чтения sales_plans';
        } else if (Array.isArray(pData)) {
          salesPlans = [...pData].sort((a, b) => Number(a.id) - Number(b.id));
        }
      }
    } catch (err) {
      planReadError = err?.message || 'Ошибка чтения sales_plans';
    }

    const startMonth = toDushanbeMonth(dateRange.startDate);
    const endMonth = toDushanbeMonth(new Date(endExclusiveMs - 1).toISOString());

    const inPeriod = (ts) => {
      if (!ts) return false;
      const ms = new Date(ts).getTime();
      return Number.isFinite(ms) && ms >= startMs && ms < endExclusiveMs;
    };

    const isVerifiedSignedDeal = (d) => d.status === 'SIGNED' && Boolean(d.contract_number) && !d.cancelled_at;
    const isCancelledDeal = (d) => d.status === 'CANCELLED' || Boolean(d.cancelled_at);

    const leadResponseMap = new Map();
    const leadLostEventMap = new Map();
    for (const l of leads) {
      const lComms = l.lead_communications || commsByLead.get(Number(l.id)) || [];
      leadResponseMap.set(Number(l.id), extractHumanFirstResponse(l, lComms));

      // Determine authoritative LOST event from lead_stage_history (never updated_at if history exists!)
      const hist = [...(l.lead_stage_history || stageHistoryByLead.get(Number(l.id)) || [])]
        .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || Number(a.id) - Number(b.id));
      const curStage = l.stage || (l.status === 'WON' ? 'SIGNED' : l.status) || 'NEW';
      if (curStage === 'LOST') {
        const lostTransitions = hist.filter((h) => h.to_stage === 'LOST');
        if (lostTransitions.length > 0) {
          const latestLost = lostTransitions[lostTransitions.length - 1];
          leadLostEventMap.set(Number(l.id), {
            lostAt: latestLost.created_at,
            actorUserId: latestLost.actor_user_id ? Number(latestLost.actor_user_id) : null
          });
        } else if (hist.length === 0) {
          leadLostEventMap.set(Number(l.id), {
            lostAt: l.updated_at || l.created_at,
            actorUserId: l.responsible_user_id ? Number(l.responsible_user_id) : null
          });
        }
      }
    }

    // Team-wide metrics (always explicitly separated from selected manager!)
    const activeStageCodes = new Set(['NEW', 'IN_PROGRESS', 'NEGOTIATION', 'MEETING_SCHEDULED', 'SHOWING_DONE', 'RESERVED', 'CONTRACT_PREP']);
    const teamActiveLeadsTotal = leads.filter((l) => activeStageCodes.has(l.stage || l.status)).length;
    const teamUnassignedActiveLeads = leads.filter((l) => activeStageCodes.has(l.stage || l.status) && !l.responsible_user_id).length;
    const teamUnassignedRatio = teamActiveLeadsTotal > 0 ? Number(((teamUnassignedActiveLeads / teamActiveLeadsTotal) * 100).toFixed(1)) : 0;

    const computeManagerMetrics = (managerId, managerName) => {
      const isTeam = managerId === null;
      const mid = Number(managerId);

      const mgrLeads = isTeam ? leads : leads.filter((l) => Number(l.responsible_user_id) === mid);
      const mgrDeals = isTeam ? deals : deals.filter((d) => Number(d.responsible_user_id) === mid);
      const mgrTasks = isTeam ? tasks : tasks.filter((t) => Number(t.assigned_user_id) === mid);

      const newLeadsList = mgrLeads.filter((l) => inPeriod(l.created_at));
      const newLeadsPeriod = newLeadsList.length;

      const activePortfolioList = mgrLeads.filter((l) =>
        ['IN_PROGRESS', 'NEGOTIATION', 'MEETING_SCHEDULED', 'SHOWING_DONE', 'RESERVED', 'CONTRACT_PREP'].includes(l.stage || l.status)
      );
      const activeLeadsPortfolio = activePortfolioList.length;
      const currentNewQueue = mgrLeads.filter((l) => (l.stage || l.status) === 'NEW').length;

      const activeSignedDeals = mgrDeals.filter((d) => isVerifiedSignedDeal(d) && inPeriod(d.signed_at || d.deal_date || d.created_at));
      const signedDealsCount = activeSignedDeals.length;
      const salesVolume = activeSignedDeals.reduce((acc, d) => acc + (Number(d.final_price_minor || 0) / 100), 0);

      const cancelledDeals = mgrDeals.filter((d) => isCancelledDeal(d) && inPeriod(d.cancelled_at || d.created_at));
      const cancelledDealsCount = cancelledDeals.length;

      // Cohort conversion: ONLY confirmed history + authoritative business facts (no synthetic backfill!)
      const cohortLeads = newLeadsList;
      let cohortConversionRate = null;
      let cohortConversionLabel = 'Недостаточно данных';
      const cohortConvertedList = [];
      const stageReachedCounts = Object.fromEntries(CANONICAL_STAGES.map((s) => [s.code, 0]));
      let leadsWithoutHistory = 0;

      if (cohortLeads.length > 0) {
        for (const l of cohortLeads) {
          const leadDeals = l.deals || [];
          const hasSigned = leadDeals.some((d) => isVerifiedSignedDeal(d));
          const hasReservedOrSigned = leadDeals.some((d) => d.status === 'RESERVED' || isVerifiedSignedDeal(d));
          const hist = l.lead_stage_history || stageHistoryByLead.get(Number(l.id)) || [];
          const lComms = l.lead_communications || commsByLead.get(Number(l.id)) || [];

          if (hist.length === 0) leadsWithoutHistory++;

          const reachedStages = new Set(['NEW']);
          const curStage = l.stage || (l.status === 'WON' ? 'SIGNED' : l.status) || 'NEW';
          reachedStages.add(curStage);

          for (const h of hist) {
            if (h.from_stage) reachedStages.add(h.from_stage);
            if (h.to_stage) reachedStages.add(h.to_stage);
          }
          for (const c of lComms) {
            if (c.event_type === 'MEETING_SCHEDULED' || c.event_type === 'MEETING_DONE') reachedStages.add('MEETING_SCHEDULED');
            if (c.event_type === 'SHOWING_SCHEDULED' || c.event_type === 'SHOWING_DONE') reachedStages.add('SHOWING_DONE');
          }
          if (hasReservedOrSigned) reachedStages.add('RESERVED');
          if (hasSigned) reachedStages.add('SIGNED');

          for (const st of CANONICAL_STAGES) {
            if (reachedStages.has(st.code)) {
              stageReachedCounts[st.code]++;
            }
          }

          if (hasSigned) cohortConvertedList.push(l);
        }
        const rate = (cohortConvertedList.length / cohortLeads.length) * 100;
        cohortConversionRate = Number(rate.toFixed(1));
        cohortConversionLabel = `${cohortConversionRate}%`;
      }

      const hasIncompleteHistory = !stageHistoryTableAvailable || (cohortLeads.length > 0 && leadsWithoutHistory === cohortLeads.length);
      const cohortFunnel = {
        totalCohort: cohortLeads.length,
        hasIncompleteHistory,
        historyNote: hasIncompleteHistory
          ? 'История переходов этапов отсутствует или неполна; показаны только подтверждённые факты'
          : null,
        stages: CANONICAL_STAGES.map((s) => ({
          stage: s.code,
          label: s.label,
          count: stageReachedCounts[s.code],
          pct: cohortLeads.length > 0 ? Number(((stageReachedCounts[s.code] / cohortLeads.length) * 100).toFixed(1)) : null
        })),
        signedCount: cohortConvertedList.length,
        signedPct: cohortConversionRate
      };

      // Human first response (unknown actor is NEVER attributed to current owner)
      const responseLeads = leads.filter((l) => {
        if (!inPeriod(l.created_at)) return false;
        const resp = leadResponseMap.get(Number(l.id));
        if (isTeam) return true;
        if (resp) return resp.actorUserId === mid;
        return Number(l.responsible_user_id) === mid;
      });

      const responseMinutesList = [];
      const noResponseLeadsList = [];
      for (const l of responseLeads) {
        const resp = leadResponseMap.get(Number(l.id));
        if (resp && Number.isFinite(resp.workingMinutes)) {
          responseMinutesList.push(resp.workingMinutes);
        } else {
          noResponseLeadsList.push(l);
        }
      }

      const firstResponseCount = responseMinutesList.length;
      const noResponseCount = noResponseLeadsList.length;
      let avgFirstActionMinutes = null;
      let avgFirstActionLabel = 'Нет подтверждённых ответов';
      let firstResponseMedianMinutes = null;
      let firstResponseP90Minutes = null;
      let firstResponseP95Minutes = null;
      const hasLimitedHistoricalBase = firstResponseCount < 5 || !commsTableAvailable;
      const historicalBaseNote = !commsTableAvailable && firstResponseCount === 0
        ? 'Историческая база коммуникаций недоступна; подтверждённых ответов нет'
        : firstResponseCount === 0
          ? 'Нет подтверждённых человеческих ответов'
          : firstResponseCount < 5
            ? `Ограниченная выборка (${firstResponseCount} из <5 ответов)`
            : null;

      if (firstResponseCount > 0) {
        const totalMins = responseMinutesList.reduce((acc, v) => acc + v, 0);
        avgFirstActionMinutes = Math.round(totalMins / firstResponseCount);
        avgFirstActionLabel = `${formatWorkingDuration(avgFirstActionMinutes)} (чел. ответ)`;
        firstResponseMedianMinutes = computePercentile(responseMinutesList, 50);
        firstResponseP90Minutes = computePercentile(responseMinutesList, 90);
        firstResponseP95Minutes = computePercentile(responseMinutesList, 95);
      }

      // GAP-08 aligned Tasks Discipline
      const completedTasksInPeriod = mgrTasks.filter((t) => t.status === 'COMPLETED' && inPeriod(t.completed_at));
      let tasksCompletedOnTime = 0;
      let tasksCompletedLate = 0;
      let tasksCompletedWithoutDue = 0;

      for (const t of completedTasksInPeriod) {
        const deadlineMs = resolveTaskDeadlineMs(t);
        if (deadlineMs === null) {
          tasksCompletedWithoutDue++;
          continue;
        }
        const completedMs = new Date(t.completed_at).getTime();
        if (completedMs <= deadlineMs) tasksCompletedOnTime++;
        else tasksCompletedLate++;
      }

      const overdueTasksList = mgrTasks.filter((t) => {
        if (t.status !== 'OPEN') return false;
        const deadlineMs = resolveTaskDeadlineMs(t);
        return deadlineMs !== null && nowMs > deadlineMs;
      });
      const tasksCurrentlyOverdue = overdueTasksList.length;
      const tasksOpenOnTrack = mgrTasks.filter((t) => {
        if (t.status !== 'OPEN') return false;
        const deadlineMs = resolveTaskDeadlineMs(t);
        return deadlineMs === null || nowMs <= deadlineMs;
      }).length;

      const totalTaskAudited = tasksCompletedOnTime + tasksCompletedLate + tasksCurrentlyOverdue;
      let taskDisciplineRate = null;
      let taskDisciplineLabel = 'Нет задач со сроком';
      if (totalTaskAudited > 0) {
        taskDisciplineRate = Number(((tasksCompletedOnTime / totalTaskAudited) * 100).toFixed(1));
        taskDisciplineLabel = `${taskDisciplineRate}%`;
      }

      // LOST events by transition timestamp in lead_stage_history & historical actor
      const lostLeadsInPeriod = leads.filter((l) => {
        const lostEv = leadLostEventMap.get(Number(l.id));
        if (!lostEv || !inPeriod(lostEv.lostAt)) return false;
        if (isTeam) return true;
        return lostEv.actorUserId === mid;
      });
      const lostLeadsCount = lostLeadsInPeriod.length;
      const lostReasonsCounts = {};
      for (const l of lostLeadsInPeriod) {
        const reasonKey = l.lost_reason_code || l.lost_reason || 'OTHER';
        lostReasonsCounts[reasonKey] = (lostReasonsCounts[reasonKey] || 0) + 1;
      }
      const lostReasonsBreakdown = Object.keys(lostReasonsCounts)
        .map((code) => ({
          code,
          label: LOST_REASON_LABELS[code] || code,
          count: lostReasonsCounts[code],
          pct: lostLeadsCount > 0 ? Number(((lostReasonsCounts[code] / lostLeadsCount) * 100).toFixed(1)) : 0
        }))
        .sort((a, b) => b.count - a.count);

      // Plan-fact
      let planVolume = null;
      let planAchievementPct = null;
      let planAchievementLabel = planReadError ? 'Ошибка чтения планов' : 'Не задан';

      if (!planReadError) {
        const activePlans = salesPlans.filter((p) => {
          if (p.status && !['APPROVED', 'ACTIVE_LOCKED'].includes(p.status)) return false;
          if (p.period && startMonth && endMonth && (p.period < startMonth || p.period > endMonth)) return false;
          if (isTeam) {
            if (cleanProjectId) return p.scope_type === 'PROJECT' && Number(p.project_id) === Number(cleanProjectId);
            return p.scope_type === 'DEPARTMENT';
          }
          return p.scope_type === 'MANAGER' && Number(p.manager_id) === mid;
        });

        if (activePlans.length > 0) {
          planVolume = Number(
            activePlans.reduce((acc, p) => acc + Number(p.target_volume_minor ?? p.target_amount_minor ?? 0) / 100, 0).toFixed(2)
          );
          if (planVolume > 0) {
            planAchievementPct = Number(((salesVolume / planVolume) * 100).toFixed(1));
            planAchievementLabel = `${planAchievementPct}%`;
          }
        }
      }

      return {
        managerId,
        managerName: managerName || (isTeam ? 'Вся команда' : 'Менеджер'),
        kpi: {
          newLeadsPeriod,
          activeLeadsPortfolio,
          currentNewQueue,
          signedDealsCount,
          salesVolume: Number(salesVolume.toFixed(2)),
          cancelledDealsCount,
          cohortConversionRate,
          cohortConversionLabel,
          cohortLeadsCount: cohortLeads.length,
          cohortFunnel,
          avgFirstActionMinutes,
          avgFirstActionLabel,
          firstResponseUnit: 'working_minutes',
          firstResponsePercentileMethod: 'linear_interpolation_r7',
          firstResponseCount,
          noResponseCount,
          firstResponseMedianMinutes,
          firstResponseP90Minutes,
          firstResponseP95Minutes,
          hasLimitedHistoricalBase,
          historicalBaseNote,
          planReadError,
          planVolume,
          planAchievementPct,
          planAchievementLabel,
          tasksCompletedOnTime,
          tasksCompletedLate,
          tasksCompletedWithoutDue,
          tasksCurrentlyOverdue,
          tasksOpenOnTrack,
          taskDisciplineRate,
          taskDisciplineLabel,
          lostLeadsCount,
          lostReasonsBreakdown
        },
        records: {
          newLeads: newLeadsList,
          activeLeads: activePortfolioList,
          signedDeals: activeSignedDeals,
          cancelledDeals,
          cohortConverted: cohortConvertedList,
          lostLeads: lostLeadsInPeriod,
          noResponse: noResponseLeadsList,
          tasksOverdue: overdueTasksList
        },
        drilldownUrls: {
          activeLeads: isTeam ? '/leads?tab=control' : `/leads?tab=control&responsibleUserId=${mid}`,
          newLeads: isTeam ? '/leads?status=NEW' : `/leads?status=NEW&responsibleUserId=${mid}`,
          signedDeals: isTeam ? '/deals?status=SIGNED' : `/deals?responsibleUserId=${mid}&status=SIGNED`,
          cancelledDeals: isTeam ? '/deals?status=CANCELLED' : `/deals?responsibleUserId=${mid}&status=CANCELLED`,
          tasksOverdue: isTeam ? '/tasks?filter=overdue' : `/tasks?filter=overdue&assignedTo=${mid}`,
          lostLeads: isTeam ? '/leads?status=LOST' : `/leads?status=LOST&responsibleUserId=${mid}`
        }
      };
    };

    const targetManagers = effectiveManagerId !== null
      ? salesManagers.filter((u) => Number(u.id) === effectiveManagerId)
      : salesManagers;

    const managersComputed = targetManagers.map((u) => ({
      user: u,
      computed: computeManagerMetrics(u.id, u.name)
    }));

    // When a specific manager is selected (or SALES_MANAGER), summary = that manager's metrics (never mixed with team!)
    const summary = effectiveManagerId !== null
      ? managersComputed[0].computed
      : computeManagerMetrics(null, 'Отдел продаж (Все сотрудники)');

    // Funnel matches selected manager scope (unique leads across 9 canonical stages)
    const stageColors = {
      NEW: '#38bdf8',
      IN_PROGRESS: '#6366f1',
      NEGOTIATION: '#f59e0b',
      MEETING_SCHEDULED: '#8b5cf6',
      SHOWING_DONE: '#ec4899',
      RESERVED: '#14b8a6',
      CONTRACT_PREP: '#0ea5e9',
      SIGNED: '#10b981',
      LOST: '#f43f5e'
    };

    const funnelStages = CANONICAL_STAGES.map((s) => ({
      status: s.code,
      label: s.label,
      count: 0,
      color: stageColors[s.code] || '#64748b'
    }));

    const funnelLeads = effectiveManagerId !== null
      ? leads.filter((l) => Number(l.responsible_user_id) === effectiveManagerId)
      : leads;

    for (const l of funnelLeads) {
      const stageCode = l.stage || (l.status === 'WON' ? 'SIGNED' : l.status) || 'NEW';
      const f = funnelStages.find((st) => st.status === stageCode);
      if (f) f.count++;
    }

    const systemWide = effectiveManagerId !== null
      ? {
          scope: 'SELECTED_MANAGER',
          activeLeadsTotal: summary.kpi.activeLeadsPortfolio + summary.kpi.currentNewQueue,
          unassignedActiveLeads: 0,
          unassignedRatio: 0,
          unassignedLabel: '0%'
        }
      : {
          scope: 'TEAM',
          activeLeadsTotal: teamActiveLeadsTotal,
          unassignedActiveLeads: teamUnassignedActiveLeads,
          unassignedRatio: teamUnassignedRatio,
          unassignedLabel: `${teamUnassignedRatio}%`
        };

    const dataVersionHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          filters: {
            period: dateRange.key,
            startDate: dateRange.startDate,
            endDate: dateRange.endDate,
            managerId: requestedManagerId,
            projectId: cleanProjectId || 'ALL'
          },
          leads: leads.map((l) => [l.id, l.updated_at || l.created_at, l.stage || l.status, l.responsible_user_id, l.interested_project_id, l.first_response_at || null]),
          deals: deals.map((d) => [d.id, d.status, d.cancelled_at || null, d.final_price_minor, d.responsible_user_id]),
          tasks: tasks.map((t) => [t.id, t.status, t.due_date || null, t.due_at || null, t.due_date_only ?? null, t.completed_at || null]),
          comms: allComms.map((c) => [c.id, c.lead_id, c.event_type, c.actor_user_id, c.occurred_at || c.created_at]),
          history: allHist.map((h) => [h.id, h.lead_id, h.to_stage, h.actor_user_id, h.created_at]),
          plans: salesPlans.map((p) => [p.id, p.period, p.scope_type, p.target_volume_minor, p.status])
        })
      )
      .digest('hex')
      .slice(0, 16);

    return {
      snapshotAt: calculatedAt,
      snapshotAtFormatted: calculatedAtFormatted,
      snapshotHash: dataVersionHash,
      dataVersionHash,
      calculatedAt,
      period: dateRange,
      filter: {
        managerId: requestedManagerId,
        projectId: cleanProjectId || 'ALL'
      },
      userRole: currentUser.role,
      isRestrictedToSelf: isSalesManager,
      systemWide,
      teamWide: isSalesManager
        ? null
        : {
            scope: 'TEAM',
            activeLeadsTotal: teamActiveLeadsTotal,
            unassignedActiveLeads: teamUnassignedActiveLeads,
            unassignedRatio: teamUnassignedRatio,
            unassignedLabel: `${teamUnassignedRatio}%`
          },
      summaryComputed: summary,
      managersComputed,
      funnel: funnelStages
    };
  }

  static async getPerformanceData(filters = {}, currentUser) {
    const dataset = await this.computeAnalyticsDataset(filters, currentUser);
    return {
      snapshotAt: dataset.snapshotAt,
      snapshotAtFormatted: dataset.snapshotAtFormatted,
      snapshotHash: dataset.snapshotHash,
      dataVersionHash: dataset.dataVersionHash,
      calculatedAt: dataset.calculatedAt,
      period: dataset.period,
      filter: dataset.filter,
      userRole: dataset.userRole,
      isRestrictedToSelf: dataset.isRestrictedToSelf,
      systemWide: dataset.systemWide,
      teamWide: dataset.teamWide,
      summary: dataset.summaryComputed.kpi,
      summaryDrilldown: dataset.summaryComputed.drilldownUrls,
      managers: dataset.managersComputed.map(({ user, computed }) => ({
        id: user.id,
        name: user.name,
        role: user.role,
        email: user.email,
        kpi: computed.kpi,
        drilldownUrls: computed.drilldownUrls
      })),
      funnel: dataset.funnel,
      lostReasons: dataset.summaryComputed.kpi.lostReasonsBreakdown
    };
  }

  static async getDrilldownData(filters = {}, currentUser) {
    const dataset = await this.computeAnalyticsDataset(filters, currentUser);
    const metric = filters.metric || 'signedDeals';
    const validMetrics = new Set([
      'newLeads', 'activeLeads', 'signedDeals', 'cancelledDeals',
      'cohortConverted', 'lostLeads', 'noResponse', 'tasksOverdue'
    ]);
    if (!validMetrics.has(metric)) {
      throw new AppError(`Неподдерживаемая метрика детализации: ${metric}`, 400);
    }

    const rawItems = dataset.summaryComputed.records[metric] || [];
    const items = rawItems.map((item) => {
      if (metric === 'signedDeals' || metric === 'cancelledDeals') {
        return {
          recordType: 'DEAL',
          id: item.id,
          contract_number: item.contract_number || null,
          lead_id: item.lead_id,
          full_name: item.leads?.full_name || null,
          status: item.status,
          final_price: Number(((item.final_price_minor || 0) / 100).toFixed(2)),
          responsible_user_id: item.responsible_user_id,
          date: item.signed_at || item.cancelled_at || item.deal_date || item.created_at
        };
      }
      if (metric === 'tasksOverdue') {
        return {
          recordType: 'TASK',
          id: item.id,
          lead_id: item.lead_id,
          title: item.title,
          status: item.status,
          due_date: item.due_date,
          due_at: item.due_at || null,
          assigned_user_id: item.assigned_user_id
        };
      }
      return {
        recordType: 'LEAD',
        id: item.id,
        full_name: item.full_name,
        phone: item.phone || null,
        status: item.status,
        stage: item.stage || item.status,
        interested_project_id: item.interested_project_id || null,
        responsible_user_id: item.responsible_user_id || null,
        lost_reason: item.lost_reason_code || item.lost_reason || null,
        created_at: item.created_at
      };
    });

    const snapshotChanged = Boolean(
      filters.expectedSnapshotHash && filters.expectedSnapshotHash !== dataset.snapshotHash
    );

    return {
      snapshotAt: dataset.snapshotAt,
      snapshotAtFormatted: dataset.snapshotAtFormatted,
      snapshotHash: dataset.snapshotHash,
      dataVersionHash: dataset.dataVersionHash,
      calculatedAt: dataset.calculatedAt,
      snapshotChanged,
      previousSnapshotHash: filters.expectedSnapshotHash || null,
      metric,
      total: items.length,
      items,
      period: dataset.period,
      filter: dataset.filter
    };
  }

  static async exportPerformanceWorkbook(filters = {}, currentUser) {
    const dataset = await this.computeAnalyticsDataset(filters, currentUser);
    const metric = filters.metric || 'signedDeals';
    const validMetrics = new Set([
      'newLeads', 'activeLeads', 'signedDeals', 'cancelledDeals',
      'cohortConverted', 'lostLeads', 'noResponse', 'tasksOverdue'
    ]);
    if (!validMetrics.has(metric)) {
      throw new AppError(`Неподдерживаемая метрика детализации: ${metric}`, 400);
    }

    const rawItems = dataset.summaryComputed.records[metric] || [];

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TOZON CRM';

    const summarySheet = workbook.addWorksheet('Сводка KPI');
    summarySheet.addRow(['Показатель', 'Значение', 'Примечание']);
    const s = dataset.summaryComputed.kpi;
    summarySheet.addRow(['Время расчёта', dataset.snapshotAtFormatted, `dataVersionHash=${dataset.dataVersionHash}`]);
    summarySheet.addRow(['Период', dataset.period.label, `${dataset.period.startDate} — ${dataset.period.endDate}`]);
    summarySheet.addRow(['Новые лиды за период', s.newLeadsPeriod, '']);
    summarySheet.addRow(['Активный портфель', s.activeLeadsPortfolio, '']);
    summarySheet.addRow(['Подписанные договоры (SIGNED)', s.signedDealsCount, 'Без расторгнутых']);
    summarySheet.addRow(['Объём продаж (SIGNED)', s.salesVolume, '']);
    summarySheet.addRow(['Расторгнутые договоры', s.cancelledDealsCount, 'Отдельно от продаж']);
    summarySheet.addRow(['Когортная конверсия', s.cohortConversionLabel, `Уникальные лиды когорты: ${s.cohortLeadsCount}`]);
    summarySheet.addRow(['Медиана первого ответа (раб. мин)', s.firstResponseMedianMinutes ?? 'Нет данных', 'R-7 линейная интерполяция']);
    summarySheet.addRow(['P90 первого ответа (раб. мин)', s.firstResponseP90Minutes ?? 'Нет данных', '']);
    summarySheet.addRow(['P95 первого ответа (раб. мин)', s.firstResponseP95Minutes ?? 'Нет данных', '']);
    summarySheet.addRow(['Без человеческого ответа', s.noResponseCount, 'Не подменяется нулём']);
    summarySheet.addRow(['План продаж', s.planVolume ?? (s.planReadError ? 'Ошибка чтения' : 'Не задан'), s.planAchievementLabel]);

    const mgrSheet = workbook.addWorksheet('Менеджеры');
    mgrSheet.addRow([
      'Менеджер', 'Новые лиды', 'SIGNED сделки', 'Объём продаж',
      'Расторжения', 'Когортная конверсия', 'Медиана ответа (мин)', 'P90 (мин)', 'P95 (мин)', 'Без ответа', 'План-факт'
    ]);
    for (const { user, computed } of dataset.managersComputed) {
      const k = computed.kpi;
      mgrSheet.addRow([
        sanitizeCellString(user.name),
        k.newLeadsPeriod,
        k.signedDealsCount,
        k.salesVolume,
        k.cancelledDealsCount,
        k.cohortConversionLabel,
        k.firstResponseMedianMinutes ?? 'Нет данных',
        k.firstResponseP90Minutes ?? 'Нет данных',
        k.firstResponseP95Minutes ?? 'Нет данных',
        k.noResponseCount,
        k.planAchievementLabel
      ]);
    }

    const detailSheet = workbook.addWorksheet('Детализация');
    detailSheet.addRow(['Тип', 'ID', 'Название / ФИО', 'Договор / Детали', 'Статус', 'Сумма', 'Ответственный ID', 'Дата']);
    for (const item of rawItems) {
      if (metric === 'signedDeals' || metric === 'cancelledDeals') {
        detailSheet.addRow([
          'DEAL',
          item.id,
          sanitizeCellString(item.leads?.full_name || ''),
          sanitizeCellString(item.contract_number || ''),
          sanitizeCellString(item.status || ''),
          Number(((item.final_price_minor || 0) / 100).toFixed(2)),
          item.responsible_user_id || '',
          item.signed_at || item.cancelled_at || item.deal_date || item.created_at || ''
        ]);
      } else if (metric === 'tasksOverdue') {
        detailSheet.addRow([
          'TASK',
          item.id,
          sanitizeCellString(item.title || ''),
          sanitizeCellString(item.due_at || item.due_date || ''),
          sanitizeCellString(item.status || ''),
          '',
          item.assigned_user_id || '',
          item.created_at || ''
        ]);
      } else {
        detailSheet.addRow([
          'LEAD',
          item.id,
          sanitizeCellString(item.full_name || ''),
          sanitizeCellString(item.phone || ''),
          sanitizeCellString(item.stage || item.status || ''),
          '',
          item.responsible_user_id || '',
          item.created_at || ''
        ]);
      }
    }

    return workbook.xlsx.writeBuffer();
  }
}
