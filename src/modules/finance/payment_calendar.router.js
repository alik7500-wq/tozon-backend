import express from 'express';
import { getDB } from '../../db/connection.js';
import { protect } from '../../middleware/auth.middleware.js';
import { allocatePaymentsFIFO, getDushanbeCurrentDateStr } from '../../utils/fifoPaymentAllocation.js';
import { matchSearchQuery } from '../../utils/searchUtils.js';

import { canReadProjectPaymentCalendar } from '../../middleware/sectionAccess.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { assignedCustomerProjectIds, isProjectSalesManager, restrictCustomerProjects, sameDealOwner } from '../deals/projectCustomerAccess.js';

const CALENDAR_PAGE_SIZE = 500;

async function readCalendarPages(buildQuery) {
  const rows = [];
  for (let start = 0; ; start += CALENDAR_PAGE_SIZE) {
    const { data, error } = await buildQuery().range(start, start + CALENDAR_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < CALENDAR_PAGE_SIZE) return rows;
  }
}

const router = express.Router();
router.use(protect);

router.get('/calendar', async (req, res, next) => {
  try {
    const projectView = isProjectSalesManager(req.user);
    if (projectView && !canReadProjectPaymentCalendar(req.user)) {
      throw new AppError('Нет доступа к календарю платежей', 403);
    }
    if (projectView) res.set('Cache-Control', 'no-store');
    const projectIds = projectView ? assignedCustomerProjectIds(req.user) : undefined;
    const join = projectView ? '!inner' : '';
    const db = getDB();

    const {
      year,
      month,
      status = 'ALL',
      project_id = 'ALL',
      lead_id = 'ALL',
      overdue_only,
      next_30_days,
      search = ''
    } = req.query;

    const todayStr = getDushanbeCurrentDateStr();
    const currentMonthStr = todayStr.substring(0, 7); // YYYY-MM
    const todayDate = new Date(todayStr);
    const thirtyDaysLaterDate = new Date(todayDate.getTime() + 30 * 24 * 60 * 60 * 1000);
    const thirtyDaysLaterStr = thirtyDaysLaterDate.toISOString().split('T')[0];

    // 1. Fetch active/signed/reserved deals
    const dealsData = projectIds?.length === 0 ? [] : await readCalendarPages(() => {
      const query = db.from('deals')
        .select(`id, contract_number, currency, status, final_price_minor, down_payment_minor, lead_id, unit_id, responsible_user_id, leads(full_name, phone), units${join}(unit_number, floors${join}(sections${join}(buildings${join}(projects${join}(id, name)))))`)
        .in('status', ['SIGNED', 'RESERVED'])
        .order('id');
      return restrictCustomerProjects(query, projectIds);
    });

    const dealIds = (dealsData || []).map(d => d.id);
    if (dealIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          items: [],
          overdueItems: [],
          summary: {
            overdueAmountUsd: 0,
            upcomingAmountUsd: 0,
            receivedAmountUsd: 0,
            advanceAmountUsd: 0,
            totalPaymentsCount: 0,
            overdueRowsCount: 0,
            paidRowsCount: 0,
            partiallyPaidRowsCount: 0,
            upcomingRowsCount: 0,
            currentMonthOverdueUsd: 0,
            currentMonthUpcomingUsd: 0,
            next30DaysUpcomingUsd: 0
          }
        }
      });
    }

    // Fetch every schedule and payment for the selected deals before applying FIFO.
    const schedulesData = [];
    const paymentsData = [];
    for (let offset = 0; offset < dealIds.length; offset += CALENDAR_PAGE_SIZE) {
      const ids = dealIds.slice(offset, offset + CALENDAR_PAGE_SIZE);
      const [schedules, payments] = await Promise.all([
        readCalendarPages(() => db.from('deal_payment_schedules')
          .select('*').in('deal_id', ids).order('due_date').order('id')),
        readCalendarPages(() => db.from('payments')
          .select('id, deal_id, amount_minor, payment_date, reference, status').in('deal_id', ids).order('id'))
      ]);
      schedulesData.push(...schedules);
      paymentsData.push(...payments);
    }

    // Group schedules and payments by deal_id
    const dealsMap = new Map();
    (dealsData || []).forEach(d => dealsMap.set(d.id, d));

    const schedulesByDeal = new Map();
    (schedulesData || []).forEach(s => {
      if (!schedulesByDeal.has(s.deal_id)) schedulesByDeal.set(s.deal_id, []);
      schedulesByDeal.get(s.deal_id).push(s);
    });

    const paymentsByDeal = new Map();
    (paymentsData || []).forEach(p => {
      if (!paymentsByDeal.has(p.deal_id)) paymentsByDeal.set(p.deal_id, []);
      paymentsByDeal.get(p.deal_id).push(p);
    });

    // 4. Run FIFO Allocation per deal
    let allCalendarItems = [];
    let totalAdvanceRemainderMinor = 0;

    for (const [dId, dealScheds] of schedulesByDeal.entries()) {
      const dealObj = dealsMap.get(dId);
      if (!dealObj) continue;

      const dealPmts = paymentsByDeal.get(dId) || [];
      const fifoRes = allocatePaymentsFIFO(dealScheds, dealPmts, dealObj.down_payment_minor, todayStr);
      
      totalAdvanceRemainderMinor += (fifoRes.advance_remainder_minor || 0);

      fifoRes.schedules.forEach(s => {
        const proj = dealObj.units?.floors?.sections?.buildings?.projects || {};
        allCalendarItems.push({
          id: s.id,
          deal_id: dId,
          payment_number: s.payment_number,
          due_date: s.due_date,
          amount_minor: s.planned_amount_minor,
          planned_amount_minor: s.planned_amount_minor,
          fifo_allocated_minor: s.fifo_allocated_minor,
          paid_amount_minor: s.paid_amount_minor,
          remaining_amount_minor: s.remaining_amount_minor,
          stored_status: s.stored_status,
          computed_status: s.computed_status,
          status: s.computed_status,
          status_mismatch: s.status_mismatch,
          contract_number: dealObj.contract_number,
          currency: dealObj.currency || 'USD',
          lead_id: dealObj.lead_id,
          lead_name: dealObj.leads?.full_name,
          lead_phone: dealObj.leads?.phone,
          unit_number: dealObj.units?.unit_number,
          project_id: proj.id,
          project_name: proj.name,
          project_read_only: projectView && !sameDealOwner(req.user, dealObj)
        });
      });
    }

    // 5. Separate overdue items list (all OVERDUE items regardless of month filter)
    const allOverdueItems = allCalendarItems.filter(item => item.status === 'OVERDUE');

    // 6. Apply filters to calendar items
    let filteredItems = [...allCalendarItems];

    if (project_id !== 'ALL') {
      filteredItems = filteredItems.filter(i => String(i.project_id) === String(project_id));
    }

    if (lead_id !== 'ALL') {
      filteredItems = filteredItems.filter(i => String(i.lead_id) === String(lead_id));
    }

    if (status !== 'ALL') {
      filteredItems = filteredItems.filter(i => i.status === status);
    }

    if (overdue_only === 'true' || overdue_only === true) {
      filteredItems = filteredItems.filter(i => i.status === 'OVERDUE');
    }

    if (next_30_days === 'true' || next_30_days === true) {
      filteredItems = filteredItems.filter(i => i.due_date >= todayStr && i.due_date <= thirtyDaysLaterStr);
    }

    if (year && year !== 'ALL') {
      filteredItems = filteredItems.filter(i => i.due_date.startsWith(String(year)));
    }

    if (month && month !== 'ALL') {
      const monthStr = String(month).padStart(2, '0');
      filteredItems = filteredItems.filter(i => {
        const parts = i.due_date.split('-');
        return parts[1] === monthStr;
      });
    }

    if (search && String(search).trim()) {
      filteredItems = filteredItems.filter(i => 
        matchSearchQuery(
          i,
          ['lead_name', 'lead_phone', 'project_name'],
          search,
          {
            phoneFields: ['lead_phone'],
            contractFields: ['contract_number'],
            unitFields: ['unit_number']
          }
        )
      );
    }

    // Sort filtered items by due_date ASC, id ASC
    filteredItems.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);

    // 7. Calculate Top Summary Cards for the current filtered selection
    const overdueAmountMinor = filteredItems
      .filter(i => i.status === 'OVERDUE')
      .reduce((sum, i) => sum + i.remaining_amount_minor, 0);

    const upcomingAmountMinor = filteredItems
      .filter(i => i.status === 'UPCOMING')
      .reduce((sum, i) => sum + i.remaining_amount_minor, 0);

    const receivedAmountMinor = filteredItems
      .reduce((sum, i) => sum + i.paid_amount_minor, 0);

    const currentMonthOverdueMinor = filteredItems
      .filter(i => i.status === 'OVERDUE' && i.due_date.startsWith(currentMonthStr))
      .reduce((sum, i) => sum + i.remaining_amount_minor, 0);

    const currentMonthUpcomingMinor = filteredItems
      .filter(i => i.status === 'UPCOMING' && i.due_date.startsWith(currentMonthStr))
      .reduce((sum, i) => sum + i.remaining_amount_minor, 0);

    const next30DaysUpcomingMinor = filteredItems
      .filter(i => i.status === 'UPCOMING' && i.due_date >= todayStr && i.due_date <= thirtyDaysLaterStr)
      .reduce((sum, i) => sum + i.remaining_amount_minor, 0);

    const overdueRowsCount = filteredItems.filter(i => i.status === 'OVERDUE').length;
    const paidRowsCount = filteredItems.filter(i => i.status === 'PAID').length;
    const partiallyPaidRowsCount = filteredItems.filter(i => i.status === 'PARTIALLY_PAID').length;
    const upcomingRowsCount = filteredItems.filter(i => i.status === 'UPCOMING').length;

    res.status(200).json({
      success: true,
      data: {
        items: filteredItems,
        overdueItems: allOverdueItems,
        summary: {
          overdueAmountUsd: overdueAmountMinor / 100,
          upcomingAmountUsd: upcomingAmountMinor / 100,
          receivedAmountUsd: receivedAmountMinor / 100,
          advanceAmountUsd: totalAdvanceRemainderMinor / 100,
          totalPaymentsCount: filteredItems.length,
          overdueRowsCount,
          paidRowsCount,
          partiallyPaidRowsCount,
          upcomingRowsCount,
          currentMonthOverdueUsd: currentMonthOverdueMinor / 100,
          currentMonthUpcomingUsd: currentMonthUpcomingMinor / 100,
          next30DaysUpcomingUsd: next30DaysUpcomingMinor / 100
        }
      }
    });

  } catch (error) {
    next(error);
  }
});

export default router;
