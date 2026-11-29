import ExcelJS from 'exceljs';
import { getDB, getServiceDB } from '../../db/connection.js';
import { parseOptionalBigInt } from '../../utils/idNormalizer.js';
import { AppError } from '../../shared/errors/errorHandler.js';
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

function toDushanbeEndIso(dateStr) {
  return new Date(`${dateStr}T23:59:59.999+05:00`).toISOString();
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

function isServiceNote(note) {
  if (!note) return true;
  if (note.author_user_id === null || note.author_user_id === undefined) return true;
  const body = String(note.body || '').trim();
  if (
    body.startsWith('[UNIT_INTEREST') ||
    body.startsWith('[Повторное обращение]') ||
    body.startsWith('[SYSTEM]')
  ) {
    return true;
  }
  return false;
}

function isAutoTask(task) {
  if (!task) return true;
  if (task.rule_key !== null && task.rule_key !== undefined && String(task.rule_key).trim() !== '') return true;
  if (task.is_auto === true) return true;
  if (task.created_by === null || task.created_by === undefined) return true;
  return false;
}

/**
 * Extracts the earliest authoritative human first response for a lead (A39).
 * Excludes auto-tasks and service notes.
 */
export function extractHumanFirstResponse(lead) {
  if (!lead || !lead.created_at) return null;

  const candidates = [];

  if (lead.first_response_at) {
    candidates.push({ ts: new Date(lead.first_response_at).getTime(), actorUserId: lead.first_contact_by_user_id || lead.responsible_user_id || null });
  }
  if (lead.first_contact_confirmed_at) {
    candidates.push({ ts: new Date(lead.first_contact_confirmed_at).getTime(), actorUserId: lead.first_contact_by_user_id || lead.responsible_user_id || null });
  }
  if (lead.first_contact_at) {
    candidates.push({ ts: new Date(lead.first_contact_at).getTime(), actorUserId: lead.first_contact_by_user_id || lead.responsible_user_id || null });
  }

  for (const n of lead.lead_notes || []) {
    if (isServiceNote(n) || !n.created_at) continue;
    candidates.push({ ts: new Date(n.created_at).getTime(), actorUserId: n.author_user_id || null });
  }

  for (const t of lead.tasks || []) {
    if (isAutoTask(t)) continue;
    if (t.created_at) {
      candidates.push({ ts: new Date(t.created_at).getTime(), actorUserId: t.created_by || t.assigned_user_id || null });
    }
    if (t.completed_at) {
      candidates.push({ ts: new Date(t.completed_at).getTime(), actorUserId: t.assigned_user_id || t.created_by || null });
    }
  }

  for (const d of lead.deals || []) {
    if (d.created_at) {
      candidates.push({ ts: new Date(d.created_at).getTime(), actorUserId: d.responsible_user_id || null });
    }
  }

  const valid = candidates.filter((c) => Number.isFinite(c.ts));
  if (valid.length === 0) return null;

  valid.sort((a, b) => a.ts - b.ts);
  const earliest = valid[0];
  const workingMinutes = calculateWorkingMinutes(lead.created_at, new Date(earliest.ts));

  return {
    respondedAt: new Date(earliest.ts).toISOString(),
    actorUserId: earliest.actorUserId ? Number(earliest.actorUserId) : (lead.responsible_user_id ? Number(lead.responsible_user_id) : null),
    workingMinutes
  };
}

/**
 * Resolves date range based on period key and business date in Asia/Dushanbe (UTC+5).
 */
export function resolveDateRange(periodKey = 'month', customStart = null, customEnd = null) {
  const todayStr = getBusinessDate();
  const [yStr, mStr, dStr] = todayStr.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);

  let startDate = toDushanbeStartIso(todayStr);
  let endDate = toDushanbeEndIso(todayStr);
  let label = 'Сегодня';

  switch (periodKey) {
    case 'today':
      startDate = toDushanbeStartIso(todayStr);
      endDate = toDushanbeEndIso(todayStr);
      label = 'Сегодня';
      break;

    case 'week': {
      const d = new Date(Date.UTC(year, month - 1, day));
      const dayOfWeek = d.getUTCDay();
      const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      d.setUTCDate(d.getUTCDate() + diffToMonday);
      const monStr = d.toISOString().split('T')[0];
      startDate = toDushanbeStartIso(monStr);
      endDate = toDushanbeEndIso(todayStr);
      label = 'Текущая неделя';
      break;
    }

    case 'month': {
      const startMonthStr = `${year}-${String(month).padStart(2, '0')}-01`;
      startDate = toDushanbeStartIso(startMonthStr);
      endDate = toDushanbeEndIso(todayStr);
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
      endDate = toDushanbeEndIso(endLastStr);
      const monthNames = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
      label = `Прошлый месяц (${monthNames[prevMonth - 1]} ${prevYear})`;
      break;
    }

    case 'quarter': {
      const qMonthStart = Math.floor((month - 1) / 3) * 3 + 1;
      const startQuarterStr = `${year}-${String(qMonthStart).padStart(2, '0')}-01`;
      startDate = toDushanbeStartIso(startQuarterStr);
      endDate = toDushanbeEndIso(todayStr);
      const qNum = Math.floor((month - 1) / 3) + 1;
      label = `Q${qNum} ${year}`;
      break;
    }

    case 'year':
      startDate = toDushanbeStartIso(`${year}-01-01`);
      endDate = toDushanbeEndIso(todayStr);
      label = `${year} год`;
      break;

    case 'custom':
      if (customStart && customEnd) {
        startDate = toDushanbeStartIso(customStart);
        endDate = toDushanbeEndIso(customEnd);
        label = `${customStart} — ${customEnd}`;
      } else {
        startDate = toDushanbeStartIso('2026-01-01');
        endDate = toDushanbeEndIso(todayStr);
        label = 'Все время';
      }
      break;

    case 'all':
    default:
      startDate = toDushanbeStartIso('2026-01-01');
      endDate = toDushanbeEndIso(todayStr);
      label = 'Все время';
      break;
  }

  return {
    key: periodKey,
    label,
    timezone: BUSINESS_TIMEZONE,
    startDate,
    endDate
  };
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
  /**
   * Single source of truth dataset for summary, per-manager KPIs, 4 modes, drilldown, and Excel export.
   */
  static async computeAnalyticsDataset(filters = {}, currentUser) {
    const db = getSecureDB();
    const cleanProjectId = parseOptionalBigInt(filters.projectId);
    const scope = await resolveAnalyticsScope(currentUser, cleanProjectId, db);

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

    const dateRange = resolveDateRange(filters.period || 'all', filters.startDate, filters.endDate);
    const today = getBusinessDate();
    let snapshotAtFormatted;
    try {
      const dt = getBusinessDateTime();
      snapshotAtFormatted = `${dt.dateStr} ${dt.timeStr}:00 (Asia/Dushanbe, UTC+5)`;
    } catch {
      snapshotAtFormatted = `${today} (Asia/Dushanbe)`;
    }
    const snapshotAt = new Date().toISOString();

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

    // 2. Fetch Leads with full attribution signals
    const { data: rawLeads, error: leadsErr } = await db
      .from('leads')
      .select(`
        id, full_name, phone, status, stage, source, responsible_user_id,
        interested_project_id, lost_reason, lost_reason_code,
        first_response_at, first_contact_confirmed_at, first_contact_at, first_contact_by_user_id,
        created_at, updated_at, archived_at,
        lead_notes ( id, author_user_id, body, created_at ),
        tasks ( id, title, type, status, rule_key, created_by, assigned_user_id, due_date, completed_at, created_at ),
        deals ( id, status, contract_number, final_price_minor, responsible_user_id, created_at, signed_at, cancelled_at )
      `)
      .is('archived_at', null);
    if (leadsErr) throw leadsErr;

    let leads = rawLeads || [];
    if (!scope.hasAllProjects) {
      leads = leads.filter(
        (l) => l.interested_project_id !== null && scope.allowedProjectIds.has(Number(l.interested_project_id))
      );
    }
    if (cleanProjectId) {
      leads = leads.filter((l) => Number(l.interested_project_id) === Number(cleanProjectId));
    }

    // 3. Fetch Deals
    const { data: rawDeals, error: dealsErr } = await db
      .from('deals')
      .select(`
        id, contract_number, lead_id, unit_id, responsible_user_id,
        status, currency, final_price_minor, deal_date, signed_at,
        cancelled_at, cancellation_reason, created_at,
        leads!lead_id ( id, full_name, interested_project_id )
      `);
    if (dealsErr) throw dealsErr;

    let deals = rawDeals || [];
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

    // 4. Fetch Tasks
    const { data: rawTasks, error: tasksErr } = await db
      .from('tasks')
      .select('id, lead_id, deal_id, assigned_user_id, created_by, rule_key, type, title, status, due_date, completed_at, created_at');
    if (tasksErr) throw tasksErr;
    const leadIdSet = new Set(leads.map((l) => Number(l.id)));
    const tasks = (rawTasks || []).filter((t) => !t.lead_id || leadIdSet.has(Number(t.lead_id)));

    // 5. Fetch Sales Plans (optional table in legacy mocks)
    let salesPlans = [];
    try {
      const plansQuery = db.from('sales_plans');
      if (plansQuery && typeof plansQuery.select === 'function') {
        const { data: pData, error: pErr } = await plansQuery.select('*');
        if (!pErr && Array.isArray(pData)) {
          salesPlans = pData;
        }
      }
    } catch {}

    if (!scope.hasAllProjects) {
      salesPlans = salesPlans.filter((p) => !p.project_id || scope.allowedProjectIds.has(Number(p.project_id)));
    }
    if (cleanProjectId) {
      salesPlans = salesPlans.filter((p) => !p.project_id || Number(p.project_id) === Number(cleanProjectId));
    }

    const startMonth = toDushanbeMonth(dateRange.startDate);
    const endMonth = toDushanbeMonth(dateRange.endDate);
    const inPeriod = (ts) => {
      if (!ts) return false;
      const iso = new Date(ts).toISOString();
      return iso >= dateRange.startDate && iso <= dateRange.endDate;
    };

    const isVerifiedSignedDeal = (d) => d.status === 'SIGNED' && Boolean(d.contract_number) && !d.cancelled_at;
    const isCancelledDeal = (d) => d.status === 'CANCELLED' || Boolean(d.cancelled_at);

    // Precompute human first responses for all leads
    const leadResponseMap = new Map();
    for (const l of leads) {
      leadResponseMap.set(Number(l.id), extractHumanFirstResponse(l));
    }

    const activeLeadsTotal = leads.filter((l) => ['NEW', 'IN_PROGRESS', 'NEGOTIATION'].includes(l.status)).length;
    const unassignedActiveLeads = leads.filter(
      (l) => ['NEW', 'IN_PROGRESS', 'NEGOTIATION'].includes(l.status) && !l.responsible_user_id
    ).length;
    const unassignedRatio = activeLeadsTotal > 0 ? Number(((unassignedActiveLeads / activeLeadsTotal) * 100).toFixed(1)) : 0;

    const computeManagerMetrics = (managerId, managerName) => {
      const isTeam = managerId === null;
      const mid = Number(managerId);

      const mgrLeads = isTeam ? leads : leads.filter((l) => Number(l.responsible_user_id) === mid);
      const mgrDeals = isTeam ? deals : deals.filter((d) => Number(d.responsible_user_id) === mid);
      const mgrTasks = isTeam ? tasks : tasks.filter((t) => Number(t.assigned_user_id) === mid);

      // Events in period
      const newLeadsList = mgrLeads.filter((l) => inPeriod(l.created_at));
      const newLeadsPeriod = newLeadsList.length;

      // Current state portfolio
      const activePortfolioList = mgrLeads.filter((l) => ['IN_PROGRESS', 'NEGOTIATION'].includes(l.status));
      const activeLeadsPortfolio = activePortfolioList.length;
      const currentNewQueue = mgrLeads.filter((l) => l.status === 'NEW').length;

      // Historical seller attribution: deals.responsible_user_id
      const activeSignedDeals = mgrDeals.filter((d) => isVerifiedSignedDeal(d) && inPeriod(d.signed_at || d.deal_date || d.created_at));
      const signedDealsCount = activeSignedDeals.length;
      const salesVolume = activeSignedDeals.reduce((acc, d) => acc + (Number(d.final_price_minor || 0) / 100), 0);

      const cancelledDeals = mgrDeals.filter((d) => isCancelledDeal(d) && inPeriod(d.cancelled_at || d.created_at));
      const cancelledDealsCount = cancelledDeals.length;

      // Cohort conversion (leads created in period, stage-by-stage, unique leads <= 100%)
      const cohortLeads = newLeadsList;
      let cohortConversionRate = null;
      let cohortConversionLabel = 'Недостаточно данных';
      const cohortConvertedList = [];
      let cohortInProgressCount = 0;
      let cohortNegotiationCount = 0;

      if (cohortLeads.length > 0) {
        for (const l of cohortLeads) {
          const leadDeals = l.deals || [];
          const hasSigned = leadDeals.some((d) => isVerifiedSignedDeal(d));
          const hasReservedOrSigned = leadDeals.some((d) => d.status === 'RESERVED' || isVerifiedSignedDeal(d));
          const stage = l.stage || l.status;

          if (hasSigned || ['IN_PROGRESS', 'NEGOTIATION', 'QUALIFIED', 'MEETING_SCHEDULED', 'SHOWING_DONE', 'RESERVED', 'CONTRACT_PREP', 'SIGNED', 'WON'].includes(stage)) {
            cohortInProgressCount++;
          }
          if (hasReservedOrSigned || ['NEGOTIATION', 'RESERVED', 'CONTRACT_PREP', 'SIGNED', 'WON'].includes(stage)) {
            cohortNegotiationCount++;
          }
          if (hasSigned) {
            cohortConvertedList.push(l);
          }
        }
        const rate = (cohortConvertedList.length / cohortLeads.length) * 100;
        cohortConversionRate = Number(rate.toFixed(1));
        cohortConversionLabel = `${cohortConversionRate}%`;
      }

      const cohortFunnel = {
        totalCohort: cohortLeads.length,
        inProgressCount: cohortInProgressCount,
        inProgressPct: cohortLeads.length > 0 ? Number(((cohortInProgressCount / cohortLeads.length) * 100).toFixed(1)) : null,
        negotiationCount: cohortNegotiationCount,
        negotiationPct: cohortLeads.length > 0 ? Number(((cohortNegotiationCount / cohortLeads.length) * 100).toFixed(1)) : null,
        signedCount: cohortConvertedList.length,
        signedPct: cohortConversionRate
      };

      // Human first response time (working_minutes): attributed to actual responder
      const responseLeads = leads.filter((l) => {
        if (!inPeriod(l.created_at)) return false;
        const resp = leadResponseMap.get(Number(l.id));
        if (isTeam) return true;
        if (resp && resp.actorUserId) return resp.actorUserId === mid;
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
      let avgFirstActionLabel = 'Нет ответов';
      let firstResponseMedianMinutes = null;
      let firstResponseP90Minutes = null;
      let firstResponseP95Minutes = null;
      const hasLimitedHistoricalBase = firstResponseCount < 5;
      const historicalBaseNote =
        firstResponseCount === 0
          ? 'Нет данных о человеческом первом ответе'
          : hasLimitedHistoricalBase
            ? `Недостаточная историческая база (${firstResponseCount} из <5 ответов)`
            : null;

      if (firstResponseCount > 0) {
        const totalMins = responseMinutesList.reduce((acc, v) => acc + v, 0);
        avgFirstActionMinutes = Math.round(totalMins / firstResponseCount);
        avgFirstActionLabel = `${formatWorkingDuration(avgFirstActionMinutes)} (чел. ответ)`;
        firstResponseMedianMinutes = computePercentile(responseMinutesList, 50);
        firstResponseP90Minutes = computePercentile(responseMinutesList, 90);
        firstResponseP95Minutes = computePercentile(responseMinutesList, 95);
      }

      // Tasks discipline
      const completedTasksInPeriod = mgrTasks.filter((t) => t.status === 'COMPLETED' && inPeriod(t.completed_at));
      let tasksCompletedOnTime = 0;
      let tasksCompletedLate = 0;

      for (const t of completedTasksInPeriod) {
        if (!t.due_date) {
          tasksCompletedOnTime++;
          continue;
        }
        const completedDateStr = new Intl.DateTimeFormat('en-CA', {
          timeZone: BUSINESS_TIMEZONE,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).format(new Date(t.completed_at));
        if (completedDateStr <= t.due_date) tasksCompletedOnTime++;
        else tasksCompletedLate++;
      }

      const overdueTasksList = mgrTasks.filter((t) => t.status === 'OPEN' && t.due_date && t.due_date < today);
      const tasksCurrentlyOverdue = overdueTasksList.length;
      const tasksOpenOnTrack = mgrTasks.filter((t) => t.status === 'OPEN' && (!t.due_date || t.due_date >= today)).length;
      const totalTaskAudited = tasksCompletedOnTime + tasksCompletedLate + tasksCurrentlyOverdue;
      let taskDisciplineRate = null;
      let taskDisciplineLabel = 'Нет задач';
      if (totalTaskAudited > 0) {
        taskDisciplineRate = Number(((tasksCompletedOnTime / totalTaskAudited) * 100).toFixed(1));
        taskDisciplineLabel = `${taskDisciplineRate}%`;
      }

      // Lost leads & reasons
      const lostLeadsInPeriod = mgrLeads.filter((l) => l.status === 'LOST' && inPeriod(l.updated_at || l.created_at));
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
      const relevantPlans = salesPlans.filter((p) => {
        if (!isTeam && p.manager_id && Number(p.manager_id) !== mid) return false;
        if (p.period && startMonth && endMonth) {
          return p.period >= startMonth && p.period <= endMonth;
        }
        return true;
      });
      const hasPlan = relevantPlans.length > 0;
      const planVolume = hasPlan
        ? Number(relevantPlans.reduce((acc, p) => acc + Number(p.target_amount_minor || p.amount_minor || 0) / 100, 0).toFixed(2))
        : null;
      const planAchievementPct =
        planVolume !== null && planVolume > 0 ? Number(((salesVolume / planVolume) * 100).toFixed(1)) : null;
      const planAchievementLabel =
        planVolume === null ? 'Не задан' : planAchievementPct === null ? 'Не задан' : `${planAchievementPct}%`;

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
          planVolume,
          planAchievementPct,
          planAchievementLabel,
          tasksCompletedOnTime,
          tasksCompletedLate,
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

    const summary = computeManagerMetrics(null, 'Отдел продаж (Все сотрудники)');

    let targetManagers = salesManagers;
    if (requestedManagerId !== 'ALL') {
      const targetId = Number(requestedManagerId);
      targetManagers = salesManagers.filter((u) => Number(u.id) === targetId);
    }

    const managersComputed = targetManagers.map((u) => ({
      user: u,
      computed: computeManagerMetrics(u.id, u.name)
    }));

    const funnelStages = [
      { status: 'NEW', label: 'Новый / В очереди', count: 0, color: '#38bdf8' },
      { status: 'IN_PROGRESS', label: 'Консультация / В работе', count: 0, color: '#6366f1' },
      { status: 'NEGOTIATION', label: 'Переговоры / Бронь', count: 0, color: '#f59e0b' },
      { status: 'SIGNED', label: 'Подписан договор', count: 0, color: '#10b981' },
      { status: 'LOST', label: 'Отказ', count: 0, color: '#f43f5e' }
    ];

    leads.forEach((l) => {
      const s = l.status || 'NEW';
      const f = funnelStages.find((stage) => stage.status === s);
      if (f) f.count++;
    });

    const verifiedSignedTotal = deals.filter((d) => isVerifiedSignedDeal(d)).length;
    const signedFunnel = funnelStages.find((s) => s.status === 'SIGNED');
    if (signedFunnel) signedFunnel.count = verifiedSignedTotal;

    return {
      snapshotAt,
      snapshotAtFormatted,
      period: dateRange,
      filter: {
        managerId: requestedManagerId,
        projectId: cleanProjectId || 'ALL'
      },
      userRole: currentUser.role,
      isRestrictedToSelf: isSalesManager,
      systemWide: {
        activeLeadsTotal,
        unassignedActiveLeads,
        unassignedRatio,
        unassignedLabel: `${unassignedRatio}%`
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
      period: dataset.period,
      filter: dataset.filter,
      userRole: dataset.userRole,
      isRestrictedToSelf: dataset.isRestrictedToSelf,
      systemWide: dataset.systemWide,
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
      'newLeads',
      'activeLeads',
      'signedDeals',
      'cancelledDeals',
      'cohortConverted',
      'lostLeads',
      'noResponse',
      'tasksOverdue'
    ]);
    if (!validMetrics.has(metric)) {
      throw new AppError(`Неподдерживаемая метрика детализации: ${metric}`, 400);
    }

    const targetComputed =
      dataset.filter.managerId !== 'ALL' && dataset.managersComputed.length === 1
        ? dataset.managersComputed[0].computed
        : dataset.summaryComputed;

    const rawItems = targetComputed.records[metric] || [];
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

    return {
      snapshotAt: dataset.snapshotAt,
      snapshotAtFormatted: dataset.snapshotAtFormatted,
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
    const drilldown = await this.getDrilldownData({ ...filters, metric }, currentUser);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TOZON CRM';

    // Sheet 1: Summary
    const summarySheet = workbook.addWorksheet('Сводка KPI');
    summarySheet.addRow(['Показатель', 'Значение', 'Примечание']);
    const s = dataset.summaryComputed.kpi;
    summarySheet.addRow(['Время среза', dataset.snapshotAtFormatted, dataset.snapshotAt]);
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
    summarySheet.addRow(['План продаж', s.planVolume ?? 'Не задан', s.planAchievementLabel]);

    // Sheet 2: Managers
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

    // Sheet 3: Drilldown records matching the active KPI filter
    const detailSheet = workbook.addWorksheet('Детализация');
    detailSheet.addRow(['Тип', 'ID', 'Название / ФИО', 'Договор / Детали', 'Статус', 'Сумма', 'Ответственный ID', 'Дата']);
    for (const item of drilldown.items) {
      detailSheet.addRow([
        item.recordType,
        item.id,
        sanitizeCellString(item.full_name || item.title || ''),
        sanitizeCellString(item.contract_number || item.phone || item.due_date || ''),
        sanitizeCellString(item.stage || item.status || ''),
        item.final_price ?? '',
        item.responsible_user_id || item.assigned_user_id || '',
        item.date || item.created_at || ''
      ]);
    }

    return workbook.xlsx.writeBuffer();
  }
}
