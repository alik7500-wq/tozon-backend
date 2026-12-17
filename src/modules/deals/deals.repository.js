import { validateDiscountForSale } from '../discounts/discounts.repository.js';
import { getDB, getServiceDB } from '../../db/connection.js';
import { validateVehicleDetails } from './vehicleDetails.validation.js';
import { prepareInstallmentPlan, prepareInstallmentTypeChange } from './installmentType.js';
import { validateAmendment } from './amendment.validation.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { getBusinessDate } from '../../utils/businessTime.js';
import { allocatePaymentsFIFO } from '../../utils/fifoPaymentAllocation.js';
import { matchSearchQuery } from '../../utils/searchUtils.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { getDealRules } from '../document-settings/configuration.js';
import { marketingAttributionService } from '../reports/marketingAttribution.service.js';

import { restrictCustomerProjects } from './projectCustomerAccess.js';

export class DealsRepository {
  static async findAll(filters = {}) {
    if (filters.projectIds?.length === 0) return [];
    const join = filters.projectIds ? '!inner' : '';
    const db = getDB();
    
    let query = db.from('deals').select(`
      *,
      leads ( full_name, phone, passport_series, passport_number, inn ),
      units${join} (
        unit_number, unit_kind, rooms, area_m2_x100, price_per_m2_minor,
        floors${join} ( floor_number, name, sections${join} ( id, name, buildings${join} ( id, name, projects${join} ( id, name, developer_name, currency ) ) ) )
      ),
      users!responsible_user_id ( name ),
      payments ( id, payment_date, created_at, amount_minor, status ),
      deal_payment_schedules ( id, due_date, amount_minor, paid_amount_minor, status )
    `).order('created_at', { ascending: false });

    if (filters.status && filters.status !== 'ALL') {
      query = query.eq('status', filters.status);
    }
    if (filters.paymentType && filters.paymentType !== 'ALL') {
      query = query.eq('payment_type', filters.paymentType);
    }
    if (filters.managerId && filters.managerId !== 'ALL') {
      query = query.eq('responsible_user_id', filters.managerId);
    }
    
    query = restrictCustomerProjects(query, filters.projectIds);
    const { data, error } = await query;
    if (error) throw error;

    let deals = data;

    // Filter by project_id
    if (filters.projectId && filters.projectId !== 'ALL') {
      deals = deals.filter(d => Number(d.units?.floors?.sections?.buildings?.projects?.id) === Number(filters.projectId));
    }

    // Filter by building_id
    if (filters.buildingId && filters.buildingId !== 'ALL') {
      deals = deals.filter(d => Number(d.units?.floors?.sections?.buildings?.id) === Number(filters.buildingId));
    }

    // Filter by period (YYYY-MM)
    if (filters.period && filters.period !== 'ALL') {
      deals = deals.filter(d => {
        const signingDate = d.signed_at || d.deal_date;
        return signingDate && String(signingDate).startsWith(filters.period);
      });
    }

    if (filters.search) {
      deals = deals.filter(d => {
        const itemToMatch = {
          contract_number: d.contract_number,
          full_name: d.leads?.full_name,
          phone: d.leads?.phone,
          passport_series: d.leads?.passport_series,
          passport_number: d.leads?.passport_number,
          inn: d.leads?.inn,
          unit_number: d.units?.unit_number,
          project_name: d.units?.floors?.sections?.buildings?.projects?.name
        };
        return matchSearchQuery(itemToMatch, ['contract_number', 'full_name', 'phone', 'inn', 'project_name'], filters.search, {
          phoneFields: ['phone'],
          contractFields: ['contract_number'],
          unitFields: ['unit_number'],
          innFields: ['inn']
        });
      });
    }

    const today = getBusinessDate();

    const mappedDeals = deals.map((deal) => {
      // Flatten the structure to match the old SQL return shape
      const p = deal.units?.floors?.sections?.buildings?.projects || {};
      
      const activePayments = deal.payments ? deal.payments.filter(pm => pm.status !== 'VOIDED') : [];
      const paidAmountMinor = activePayments.reduce((acc, pm) => acc + (pm.amount_minor || 0), 0);
      const remainingDebt = Math.max(0, (deal.final_price_minor || 0) - paidAmountMinor);
      const paidPercent = deal.final_price_minor > 0 ? Number(((paidAmountMinor / deal.final_price_minor) * 100).toFixed(2)) : 0;
      const isOverdue = deal.status === 'RESERVED' && deal.reservation_expires_at && deal.reservation_expires_at < today;

      // Use the same payment allocation as deal details and SMS templates.
      const rawSchedules = deal.deal_payment_schedules || [];
      const { schedules } = allocatePaymentsFIFO(rawSchedules, activePayments, deal.down_payment_minor || 0, today);
      const overdueSchedules = schedules.filter((s) => {
        const planned = s.amount_minor || 0;
        const paid = s.paid_amount_minor || 0;
        return s.due_date < today && planned - paid > 0;
      });

      const overdueAmountMinor = overdueSchedules.reduce((sum, s) => {
        const planned = s.amount_minor || 0;
        const paid = s.paid_amount_minor || 0;
        return sum + Math.max(0, planned - paid);
      }, 0);

      const areaM2 = deal.units?.area_m2_x100 ? (deal.units.area_m2_x100 / 100) : 0;
      const computedDealPricePerM2 = deal.deal_price_per_m2_minor ?? (areaM2 > 0 ? Math.round(deal.final_price_minor / areaM2) : deal.units?.price_per_m2_minor);

      const dpCoveredMinor = Math.min(paidAmountMinor, deal.down_payment_minor || 0);
      const dpRemainingMinor = Math.max(0, (deal.down_payment_minor || 0) - dpCoveredMinor);

      return {
        ...deal,
        first_payment_date: deal.first_payment_date || rawSchedules.map(s => s.due_date).filter(Boolean).sort()[0] || null,
        lead_name: deal.leads?.full_name,
        lead_phone: deal.leads?.phone,
        passport_series: deal.leads?.passport_series,
        passport_number: deal.leads?.passport_number,
        inn: deal.leads?.inn,
        unit_number: deal.units?.unit_number,
        unit_kind: deal.units?.unit_kind || 'APARTMENT',
        unit_rooms: deal.units?.rooms,
        area_m2_x100: deal.units?.area_m2_x100,
        deal_price_per_m2_minor: computedDealPricePerM2,
        unit_price_per_m2_minor: deal.units?.price_per_m2_minor,
        price_per_m2_minor: computedDealPricePerM2,
        exchange_rate: deal.exchange_rate || 9.29,
        floor_number: deal.units?.floors?.floor_number,
        floor_name: deal.units?.floors?.name,
        section_name: deal.units?.floors?.sections?.name,
        building_name: deal.units?.floors?.sections?.buildings?.name,
        project_id: p.id,
        project_name: p.name,
        developer_name: p.developer_name,
        project_currency: p.currency,
        manager_name: deal.users?.name,
        down_payment_covered_minor: dpCoveredMinor,
        down_payment_remaining_minor: dpRemainingMinor,
        paid_amount_minor: paidAmountMinor,
        total_paid_minor: paidAmountMinor,
        remaining_debt_minor: remainingDebt,
        overdue_amount_minor: overdueAmountMinor,
        overdue_schedule_count: overdueSchedules.length,
        paid_percent: paidPercent,
        is_reservation_expired: !!isOverdue,
        // clean up nested objects to avoid confusion
        leads: undefined, units: undefined, users: undefined, payments: undefined, deal_payment_schedules: undefined
      };
    });

    try {
      return await marketingAttributionService.enrichDealsList(mappedDeals);
    } catch {
      return mappedDeals;
    }
  }

  static async getStats(projectIds) {
    const db = getDB();
    const baseFields = 'status, final_price_minor, payment_type';
    const projectFields = 'units!inner(floors!inner(sections!inner(buildings!inner(projects!inner(id))))), payments(amount_minor, status), deal_payment_schedules(paid_amount_minor)';
    const query = db.from('deals').select(projectIds ? `${baseFields}, ${projectFields}` : baseFields);
    const { data: deals, error } = projectIds?.length === 0
      ? { data: [], error: null }
      : await restrictCustomerProjects(query, projectIds);
    if (error) throw error;
    
    let total_deals = 0, signed_count = 0, total_signed_revenue_minor = 0;
    let reserved_count = 0, total_reserved_volume_minor = 0;
    let cancelled_count = 0, installment_plans_count = 0;

    deals.forEach(d => {
      total_deals++;
      if (d.status === 'SIGNED') {
        signed_count++;
        total_signed_revenue_minor += d.final_price_minor;
        if (d.payment_type === 'INSTALLMENT' || d.payment_type === 'PARTIAL_BARTER') {
          installment_plans_count++;
        }
      } else if (d.status === 'RESERVED') {
        reserved_count++;
        total_reserved_volume_minor += d.final_price_minor;
      } else if (d.status === 'CANCELLED') {
        cancelled_count++;
      }
    });

    const pmts = projectIds
      ? deals.flatMap(deal => deal.payments.filter(payment => payment.status && payment.status !== 'VOIDED'))
      : (await db.from('payments').select('amount_minor, status, deal_id').not('deal_id', 'is', null).neq('status', 'VOIDED')).data;
    const scheds = projectIds
      ? deals.flatMap(deal => deal.deal_payment_schedules)
      : (await db.from('deal_payment_schedules').select('paid_amount_minor')).data;
    
    const paymentsSum = (pmts || []).reduce((acc, p) => acc + (p.amount_minor || 0), 0);
    const scheduleSum = (scheds || []).reduce((acc, s) => acc + (s.paid_amount_minor || 0), 0);
    
    const totalCollected = Math.max(paymentsSum, scheduleSum);
    const outstandingDebt = Math.max(0, total_signed_revenue_minor - totalCollected);

    return {
      total_deals,
      signed_count,
      total_signed_revenue_minor,
      reserved_count,
      total_reserved_volume_minor,
      cancelled_count,
      installment_plans_count,
      total_collected_minor: totalCollected,
      outstanding_debt_minor: outstandingDebt,
    };
  }

  // Owner, status and project of a deal: enough to decide whether a manager may record a receipt on it.
  static async findPaymentScope(id) {
    const { data, error } = await getDB().from('deals')
      .select('responsible_user_id, status, units ( floors ( sections ( buildings ( project_id ) ) ) )')
      .eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      responsible_user_id: data.responsible_user_id,
      status: data.status,
      project_id: data.units?.floors?.sections?.buildings?.project_id ?? null
    };
  }

  static async findOwner(id) {
    const { data, error } = await getDB().from('deals').select('responsible_user_id').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }

  static async getDealById(id, projectIds) {
    if (projectIds?.length === 0) return null;
    const join = projectIds ? '!inner' : '';
    const db = getDB();
    const query = db.from('deals').select(`
      *,
      leads ( full_name, phone, secondary_phone, passport_series, passport_number, passport_issued_by, passport_issue_date, birth_date, registration_address, inn ),
      units${join} (
        unit_number, unit_kind, rooms, area_m2_x100, price_per_m2_minor, status,
        layout_types ( id, name, code, image_path, technical_plan_path, furnished_plan_path ),
        floors${join} ( floor_number, name, sections${join} ( name, buildings${join} ( name, projects${join} ( id, name, developer_name, address, currency ) ) ) )
      ),
      users!responsible_user_id ( name, email ),
      payments ( *, users!created_by_user_id ( name ) ),
      deal_payment_schedules ( * )
    `).eq('id', id);
    const { data: deal, error } = await restrictCustomerProjects(query, projectIds).single();
    
    if (error && error.code !== 'PGRST116') throw error;
    if (!deal) return null;

    const today = getBusinessDate();
    const p = deal.units?.floors?.sections?.buildings?.projects || {};

    // Process Payments
    const payments = deal.payments || [];
    payments.sort((a, b) => new Date(b.payment_date) - new Date(a.payment_date) || new Date(b.created_at) - new Date(a.created_at));
    
    const formattedPayments = payments.map(pm => ({
      ...pm,
      created_by_name: pm.users?.name,
      users: undefined
    }));

    const activePayments = payments.filter(pm => pm.status !== 'VOIDED');
    const paid_amount_minor = activePayments.reduce((sum, pm) => sum + (pm.amount_minor || 0), 0);

    // Process Schedules using FIFO Waterfall Allocation
    const rawSchedules = deal.deal_payment_schedules || [];
    const fifoResult = allocatePaymentsFIFO(rawSchedules, activePayments, deal.down_payment_minor || 0, today);
    const schedules = fifoResult.schedules;
    const remaining_debt_minor = Math.max(0, (deal.final_price_minor || 0) - paid_amount_minor);
    const paid_percent = deal.final_price_minor > 0 ? Number(((paid_amount_minor / deal.final_price_minor) * 100).toFixed(2)) : 0;

    const areaM2 = deal.units?.area_m2_x100 ? (deal.units.area_m2_x100 / 100) : 0;
    const computedDealPricePerM2 = deal.deal_price_per_m2_minor ?? (areaM2 > 0 ? Math.round(deal.final_price_minor / areaM2) : deal.units?.price_per_m2_minor);

    const baseDealObj = {
      ...deal,
      lead_name: deal.leads?.full_name,
      lead_phone: deal.leads?.phone,
      lead_secondary_phone: deal.leads?.secondary_phone,
      passport_series: deal.leads?.passport_series,
      passport_number: deal.leads?.passport_number,
      passport_issued_by: deal.leads?.passport_issued_by,
      passport_issue_date: deal.leads?.passport_issue_date,
      birth_date: deal.leads?.birth_date,
      registration_address: deal.leads?.registration_address,
      inn: deal.leads?.inn,
      unit_number: deal.units?.unit_number,
      unit_kind: deal.units?.unit_kind || 'APARTMENT',
      unit_rooms: deal.units?.rooms,
      area_m2_x100: deal.units?.area_m2_x100,
      deal_price_per_m2_minor: computedDealPricePerM2,
      unit_price_per_m2_minor: deal.units?.price_per_m2_minor,
      price_per_m2_minor: computedDealPricePerM2,
      exchange_rate: deal.exchange_rate ? Number(deal.exchange_rate) : null,
      unit_status: deal.units?.status,
      layout_id: deal.units?.layout_types?.id,
      layout_name: deal.units?.layout_types?.name,
      layout_code: deal.units?.layout_types?.code,
      layout_image_path: deal.units?.layout_types?.image_path,
      technical_plan_path: deal.units?.layout_types?.technical_plan_path,
      furnished_plan_path: deal.units?.layout_types?.furnished_plan_path,
      floor_number: deal.units?.floors?.floor_number,
      floor_name: deal.units?.floors?.name,
      section_name: deal.units?.floors?.sections?.name,
      building_name: deal.units?.floors?.sections?.buildings?.name,
      project_id: p.id,
      project_name: p.name,
      developer_name: p.developer_name,
      project_address: p.address,
      project_currency: p.currency,
      down_payment_covered_minor: fifoResult.down_payment_covered_minor || 0,
      down_payment_remaining_minor: Math.max(0, (deal.down_payment_minor || 0) - (fifoResult.down_payment_covered_minor || 0)),
      schedules,
      pko_allocations: fifoResult.pko_allocations || [],
      payments: formattedPayments,
      paid_amount_minor,
      total_paid_minor: paid_amount_minor,
      remaining_debt_minor,
      paid_percent,
      leads: undefined, units: undefined, users: undefined, deal_payment_schedules: undefined
    };

    try {
      return await marketingAttributionService.enrichDealWithAttribution(baseDealObj);
    } catch {
      return baseDealObj;
    }
  }

  static async createDeal(data, responsibleUserId) {
    const vehicleDetails = validateVehicleDetails(data.vehicle_details);
    if (vehicleDetails && !['BARTER', 'PARTIAL_BARTER'].includes(data.payment_type)) throw new AppError('Автомобиль можно указать только для бартерной сделки', 400);
    const db = getDB();
    const now = new Date().toISOString();
    const dealDate = data.deal_date || now.split('T')[0];
    const rules = await getDealRules();
    const basePrice = Number(data.base_price_minor || data.final_price_minor);
    const discountPercent = basePrice > 0 ? Math.max(0, (basePrice - Number(data.final_price_minor)) / basePrice * 100) : 0;
    if (discountPercent > rules.max_discount_percent + 0.000001) throw new AppError(`Скидка превышает лимит ${rules.max_discount_percent}% в настройках компании`, 400);

    // 1. Verify Unit
    const { data: unit, error: unitErr } = await db.from('units').select('*, floors(sections(buildings(projects(id, code, currency))))').eq('id', data.unit_id).single();
    if (unitErr || !unit) throw new AppError('Объект не найден', 404);
    if (unit.status !== 'AVAILABLE') throw new AppError('Объект недоступен для оформления', 409);

    if (['PARKING', 'COMMERCIAL'].includes(unit.unit_kind) && (!Number.isSafeInteger(Number(data.final_price_minor)) || Number(data.final_price_minor) <= 0)) {
      throw new AppError('Укажите положительную стоимость объекта', 400);
    }

    const discountSnapshot = await validateDiscountForSale(data, unit);

    // 2. Contract Number
    const { count, error: countErr } = await db.from('deals').select('*', { count: 'exact', head: true });
    if (countErr) throw countErr;
    const pCur = unit.floors?.sections?.buildings?.projects?.currency || 'TJS';
    let contractNumber = String((count || 0) + 1).padStart(4, '0');

    const finalStatus = data.status || 'SIGNED';
    let reservationExpiresAt = data.reservation_expires_at || null;
    if (finalStatus === 'RESERVED' && !reservationExpiresAt) {
      const d = new Date();
      d.setDate(d.getDate() + rules.reservation_days);
      reservationExpiresAt = d.toISOString().split('T')[0];
    }

    const unitAreaM2 = unit.area_m2_x100 ? (unit.area_m2_x100 / 100) : 0;
    const computedDealPricePerM2 = unit.unit_kind === 'PARKING' && unit.manual_total_price_minor != null ? 0 : data.deal_price_per_m2_minor || (unitAreaM2 > 0 ? Math.round(data.final_price_minor / unitAreaM2) : (unit.price_per_m2_minor || 0));

    if (['INSTALLMENT','PARTIAL_BARTER'].includes(data.payment_type)) {
      const interval = Number(data.installment_interval_months ?? 1);
      const firstDate = data.first_payment_date || data.schedules?.[0]?.due_date;
      if (!Number.isInteger(interval) || interval < 1 || interval > 12) throw new AppError('Интервал должен быть от 1 до 12 месяцев', 400);
      if (firstDate && (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(firstDate) || !Number.isFinite(Date.parse(firstDate)) || firstDate < data.deal_date)) throw new AppError('Неверная дата первого платежа', 400);
    }
    const installmentPlan = prepareInstallmentPlan(data);

    // 3. Insert Deal
    const { data: newDeal, error: dealErr } = await db.from('deals').insert([{
      contract_number: contractNumber,
      lead_id: data.lead_id,
      unit_id: data.unit_id,
      responsible_user_id: responsibleUserId,
      status: finalStatus,
      payment_type: data.payment_type || 'FULL',
      currency: pCur,
      base_price_minor: data.base_price_minor,
      discount_minor: data.discount_minor || 0,
      ...(discountSnapshot ? { discount_snapshot: discountSnapshot } : {}),
      final_price_minor: data.final_price_minor,
      deal_price_per_m2_minor: computedDealPricePerM2,
      exchange_rate: data.exchange_rate !== undefined && data.exchange_rate !== null ? parseFloat(data.exchange_rate) : null,
      down_payment_minor: data.down_payment_minor || 0,
      installment_months: data.installment_months || 0,
      first_payment_date: data.first_payment_date || data.schedules?.[0]?.due_date || null,
      installment_interval_months: Number(data.installment_interval_months) || 1,
      installment_type: installmentPlan.installment_type,
      installment_settings: installmentPlan.installment_settings,
      barter_description: data.barter_description || null,
      ...(vehicleDetails ? { vehicle_details: vehicleDetails } : {}),
      barter_amount_minor: data.barter_amount_minor || 0,
      reservation_expires_at: reservationExpiresAt,
      deal_date: dealDate,
      signed_at: finalStatus === 'SIGNED' ? now : null,
      created_at: now,
      updated_at: now,
    }]).select().single();
    if (dealErr) throw dealErr;
    contractNumber = newDeal.contract_number;

    // 4 & 5. Update Unit and Lead
    await db.from('units').update({ status: finalStatus === 'SIGNED' ? 'SOLD' : 'RESERVED', updated_at: now }).eq('id', data.unit_id);
    await db.from('leads').update({ status: finalStatus === 'SIGNED' ? 'WON' : 'NEGOTIATION', updated_at: now }).eq('id', data.lead_id);

    // 6. Schedules
    if (data.schedules && data.schedules.length > 0) {
      const inserts = data.schedules.map((s, i) => ({
        deal_id: newDeal.id,
        payment_number: i + 1,
        due_date: s.due_date,
        amount_minor: s.amount_minor,
        paid_amount_minor: s.paid_amount_minor || 0,
        status: s.status || 'UPCOMING',
        created_at: now,
        updated_at: now
      }));
      await db.from('deal_payment_schedules').insert(inserts);
    }

    // 7. Initial Payment
    if (finalStatus === 'SIGNED' && data.record_initial_payment && data.down_payment_minor > 0) {
      const pkoRef = data.initial_payment_reference 
        ? (data.initial_payment_reference.trim().toUpperCase().startsWith('ПКО') ? data.initial_payment_reference.trim() : `ПКО-${data.initial_payment_reference.trim()}`)
        : `ПКО-${contractNumber}`;

      await db.from('payments').insert([{
        deal_id: newDeal.id,
        amount_minor: data.down_payment_minor,
        currency: pCur || 'USD',
        amount_tjs: data.amount_tjs ? Number(data.amount_tjs) : null,
        amount_usd: data.amount_usd ? Number(data.amount_usd) : null,
        exchange_rate: data.exchange_rate ? Number(data.exchange_rate) : null,
        cash_desk_id: data.cash_desk_id || data.initial_payment_cash_desk_id || null,
        payment_date: data.initial_payment_date || dealDate,
        method: data.initial_payment_method || 'CASH',
        reference: pkoRef,
        comment: data.initial_payment_comment || `Первоначальный взнос по договору №${contractNumber}`,
        created_by_user_id: responsibleUserId,
        created_at: now
      }]);
    }

    if (finalStatus === 'RESERVED') {
      NotificationsService.notifyReservationCreated({
        id: newDeal.id,
        contract_number: contractNumber,
        unit_number: unit.unit_number,
        unit_kind: unit.unit_kind || 'APARTMENT',
        responsible_user_id: responsibleUserId
      }).catch(err => {
        console.warn('Failed to dispatch RESERVATION_CREATED notification:', err);
      });
    }

    const rawSalesSource = String(data.sales_source || data.salesSource || '').trim().toUpperCase();
    if (['DIRECT', 'MARKETER'].includes(rawSalesSource)) {
      await marketingAttributionService.updateDealSalesSource(
        newDeal.id,
        {
          salesSource: rawSalesSource,
          marketingPartnerId: data.marketing_partner_id ?? data.marketingPartnerId ?? null,
          marketerName: data.marketer_name ?? data.marketerName ?? '',
          reason: 'Указан при создании сделки'
        },
        { id: responsibleUserId, role: 'ADMIN' },
        { isSigningFlow: true }
      );
    }

    return this.getDealById(newDeal.id);
  }

  static async signDeal(id, userId, payload = {}) {
    const db = getDB();
    const now = new Date().toISOString();
    
    const { data: deal } = await db.from('deals').select('*').eq('id', id).single();
    if (!deal) throw new AppError('Сделка не найдена', 404);
    if (deal.status === 'SIGNED') throw new AppError('Сделка уже подписана', 400);
    if (deal.status === 'CANCELLED') throw new AppError('Нельзя подписать отмененную сделку', 400);

    // A resettlement deal must not be signed through the generic flow:
    // this flow does not reconcile the signed contract amount with the
    // case-wide approved allocation and existing payments.
    const { data: resettlementLinks, error: resettlementError } = await getServiceDB()
      .from('resettlement_case_units').select('case_id').eq('deal_id', id).limit(1);
    if (resettlementError) throw new AppError('Не удалось проверить связь сделки с переселением', 503);
    if (resettlementLinks?.length) {
      throw new AppError('Договор относится к переселению. Используйте специальное оформление с согласованной стоимостью и дополнительным соглашением.', 409);
    }

    const rawSalesSource = String(payload?.sales_source || payload?.salesSource || '').trim().toUpperCase();
    if (['DIRECT', 'MARKETER'].includes(rawSalesSource)) {
      await marketingAttributionService.updateDealSalesSource(
        id,
        {
          salesSource: rawSalesSource,
          marketingPartnerId: payload?.marketing_partner_id ?? payload?.marketingPartnerId ?? null,
          marketerName: payload?.marketer_name ?? payload?.marketerName ?? '',
          reason: 'Подтверждён при подписании договора'
        },
        { id: userId, role: 'ADMIN' },
        { isSigningFlow: true }
      );
    }

    await db.from('deals').update({ status: 'SIGNED', signed_at: now, updated_at: now }).eq('id', id);
    await db.from('units').update({ status: 'SOLD', updated_at: now }).eq('id', deal.unit_id);
    await db.from('leads').update({ status: 'WON', updated_at: now }).eq('id', deal.lead_id);

    return this.getDealById(id);
  }

  static async cancelDeal(id, reason, userId, userRole) {
    const db = getDB();
    const now = new Date().toISOString();

    const { data: deal } = await db.from('deals').select('*, payments(*)').eq('id', id).single();
    if (!deal) throw new AppError('Сделка не найдена', 404);
    if (deal.status === 'CANCELLED') throw new AppError('Сделка уже отменена / расторгнута', 400);

    const activePayments = (deal.payments || []).filter(p => p.status !== 'VOIDED');
    const paidTotalMinor = activePayments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);

    if (deal.status === 'SIGNED' || paidTotalMinor > 0) {
      throw new AppError(
        'По данной сделке имеется подписанный договор или проведенные платежи. Простая отмена запрещена. Используйте процедуру расторжения сделки (/api/deals/:id/terminate)',
        400,
        'TERMINATION_FLOW_REQUIRED'
      );
    }

    if (userRole !== 'ADMIN' && userRole !== 'MANAGER' && userRole !== 'SALES_MANAGER') {
      throw new AppError('У вас нет прав на отмену бронирования', 403);
    }

    await db.from('deals').update({ status: 'CANCELLED', cancelled_at: now, cancellation_reason: reason || 'Отмена брони пользователем', updated_at: now }).eq('id', id);
    await db.from('units').update({ status: 'AVAILABLE', updated_at: now }).eq('id', deal.unit_id);

    return this.getDealById(id);
  }

  static async terminateDeal(id, data, userId, userRole) {
    if (userRole !== 'ADMIN') {
      throw new AppError('Операция расторжения сделки доступна только администраторам', 403);
    }

    const db = getDB();
    const now = new Date().toISOString();

    // Stable deterministic idempotency key tied to deal ID
    const idempotencyKey = data.idempotency_key ? String(data.idempotency_key).trim() : `TERMINATE_DEAL_${id}`;

    // 1. Try PostgreSQL Atomic RPC Function if available
    try {
      const { data: rpcResult, error: rpcErr } = await db.rpc('terminate_deal_atomic', {
        p_deal_id: Number(id),
        p_user_id: Number(userId),
        p_reason: data.reason ? String(data.reason).trim() : null,
        p_comment: data.comment ? String(data.comment).trim() : null,
        p_refund_amount_minor: Number(data.refund_amount_minor || 0),
        p_retention_reason: data.retention_reason ? String(data.retention_reason).trim() : null,
        p_cash_desk_id: data.cash_desk_id || null,
        p_idempotency_key: idempotencyKey,
        p_effective_date: data.effective_date || now.split('T')[0]
      });

      if (!rpcErr && rpcResult) {
        return this.getDealById(id);
      }
      if (rpcErr && rpcErr.message && !rpcErr.message.includes('does not exist') && !rpcErr.message.includes('function')) {
        throw new AppError(rpcErr.message, 400);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }

    // 2. JS-level Fallback Execution (Pre-migration execution)
    const { data: deal, error: dealErr } = await db.from('deals')
      .select('*, leads(*), units(*), payments(*), deal_payment_schedules(*)')
      .eq('id', id)
      .single();

    if (dealErr || !deal) throw new AppError('Сделка не найдена', 404);

    if (deal.status === 'CANCELLED') {
      throw new AppError('Сделка уже расторгнута / отменена', 400);
    }

    const activePayments = (deal.payments || []).filter(p => p.status !== 'VOIDED');
    const paidTotalMinor = activePayments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);

    const reason = data.reason ? String(data.reason).trim() : null;
    if (!reason) {
      throw new AppError('Причина расторжения договора обязательна', 400);
    }

    const refundAmountMinor = parseInt(data.refund_amount_minor || 0, 10);
    if (isNaN(refundAmountMinor) || refundAmountMinor < 0) {
      throw new AppError('Сумма возврата не может быть отрицательной', 400);
    }

    if (paidTotalMinor === 0) {
      if (refundAmountMinor > 0) {
        throw new AppError('По данной сделке нет фактических платежей. Сумма возврата должна быть равна 0', 400);
      }
    } else {
      if (refundAmountMinor > paidTotalMinor) {
        throw new AppError(
          `Сумма возврата (${(refundAmountMinor / 100).toFixed(2)}) не может превышать фактически полученную сумму (${(paidTotalMinor / 100).toFixed(2)})`,
          400
        );
      }
    }

    const retainedAmountMinor = paidTotalMinor - refundAmountMinor;
    const retentionReason = data.retention_reason ? String(data.retention_reason).trim() : null;
    if (retainedAmountMinor > 0 && !retentionReason) {
      throw new AppError('При наличии удержанной суммы необходимо указать основание удержания', 400);
    }

    const cashDeskId = data.cash_desk_id || null;
    if (refundAmountMinor > 0 && !cashDeskId) {
      throw new AppError('Касса списания обязательна при возврате денежных средств', 400);
    }

    let refundExpenseId = null;
    if (refundAmountMinor > 0) {
      // Check existing expense by deterministic idempotency key
      const { data: existingExp } = await db.from('expenses')
        .select('id')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (existingExp) {
        refundExpenseId = existingExp.id;
      } else {
        const contractNum = deal.contract_number ? `№${deal.contract_number}` : `№${deal.id}`;
        const expensePayload = {
          category: 'Возврат средств (расторжение договора)',
          amount_minor: refundAmountMinor,
          currency: deal.currency || 'USD',
          expense_date: data.effective_date || now.split('T')[0],
          recipient: deal.leads?.full_name || 'Клиент',
          description: `Возврат денежных средств при расторжении договора ${contractNum}. ${data.comment || ''}`.trim(),
          reference: `РКО-ВОЗВРАТ-${deal.contract_number || deal.id}`,
          cash_desk_id: cashDeskId,
          idempotency_key: idempotencyKey,
          created_by_user_id: userId,
          created_at: now
        };

        try {
          expensePayload.deal_id = id;
        } catch (e) {}

        const { data: insertedExp, error: expErr } = await db.from('expenses')
          .insert([expensePayload])
          .select()
          .single();

        if (expErr) throw new AppError(`Ошибка создания возвратного РКО: ${expErr.message}`, 500);
        refundExpenseId = insertedExp.id;
      }
    }

    const dealUpdatePayload = {
      status: 'CANCELLED',
      cancelled_at: now,
      cancellation_reason: reason,
      updated_at: now
    };

    try {
      dealUpdatePayload.paid_at_termination_minor = paidTotalMinor;
      dealUpdatePayload.refund_amount_minor = refundAmountMinor;
      dealUpdatePayload.retained_amount_minor = retainedAmountMinor;
      dealUpdatePayload.refund_expense_id = refundExpenseId;
      dealUpdatePayload.terminated_by_user_id = userId;
    } catch (e) {}

    const { error: updateErr } = await db.from('deals')
      .update(dealUpdatePayload)
      .eq('id', id);

    if (updateErr) {
      await db.from('deals').update({
        status: 'CANCELLED',
        cancelled_at: now,
        cancellation_reason: reason,
        updated_at: now
      }).eq('id', id);
    }

    await db.from('units').update({
      status: 'AVAILABLE',
      updated_at: now
    }).eq('id', deal.unit_id);

    // Process deal_payment_schedules:
    // Preserves original amount_minor (planned) and paid_amount_minor (fact) for PARTIAL items,
    // transitions uncollected obligations to CANCELLED status.
    const schedules = deal.deal_payment_schedules || [];
    for (const sched of schedules) {
      if (sched.status === 'PAID') {
        continue;
      } else {
        try {
          await db.from('deal_payment_schedules')
            .update({
              status: 'CANCELLED',
              updated_at: now
            })
            .eq('id', sched.id);
        } catch (err) {
          // Fallback if CANCELLED status not yet in check constraint
          await db.from('deal_payment_schedules')
            .update({
              status: sched.paid_amount_minor > 0 ? 'PAID' : 'UPCOMING',
              updated_at: now
            })
            .eq('id', sched.id);
        }
      }
    }

    try {
      await db.from('deal_audit_logs').insert([{
        deal_id: id,
        user_id: userId,
        action: 'TERMINATE_DEAL',
        changes_json: {
          contract_number: deal.contract_number,
          unit_id: deal.unit_id,
          lead_id: deal.lead_id,
          contract_total: deal.final_price_minor,
          paid_total: paidTotalMinor,
          refund_amount: refundAmountMinor,
          retained_amount: retainedAmountMinor,
          refund_expense_id: refundExpenseId,
          cash_desk_id: cashDeskId,
          reason,
          retention_reason: retentionReason,
          comment: data.comment || null,
          idempotency_key: idempotencyKey
        },
        created_at: now
      }]);
    } catch (auditErr) {
      console.warn('Failed to insert audit log for termination:', auditErr);
    }

    return this.getDealById(id);
  }

  static async extendReservation(id, newExpiresAt, userId) {
    const db = getDB();
    const now = new Date().toISOString();

    const { data: deal } = await db.from('deals').select('*').eq('id', id).single();
    if (!deal) throw new AppError('Сделка не найдена', 404);
    if (deal.status !== 'RESERVED') throw new AppError('Продлить можно только активную бронь', 400);

    await db.from('deals').update({ reservation_expires_at: newExpiresAt, updated_at: now }).eq('id', id);
    return this.getDealById(id);
  }

  static async recordPayment(dealId, data, userId) {
    const db = getDB();
    const now = new Date().toISOString();
    const paymentDate = data.payment_date || now.split('T')[0];
    const amountMinor = data.amount_minor;
    const idempotencyKey = data.idempotency_key;

    if (!idempotencyKey || !idempotencyKey.trim()) {
      throw new AppError('Ключ идемпотентности обязателен для проведения ПКО', 400);
    }
    if (!amountMinor || amountMinor <= 0) {
      throw new AppError('Сумма платежа должна быть больше нуля', 400);
    }

    // 1. Попытка вызова атомарной PostgreSQL RPC функции (единая транзакция)
    let paymentRecord = null;
    let isDuplicate = false;

    try {
      const { data: rpcResult, error: rpcErr } = await db.rpc('create_atomic_payment', {
        p_deal_id: Number(dealId),
        p_schedule_id: data.schedule_id ? Number(data.schedule_id) : null,
        p_amount_minor: Number(amountMinor),
        p_payment_date: String(paymentDate),
        p_method: String(data.method || 'CASH'),
        p_reference: data.reference ? String(data.reference) : null,
        p_comment: data.comment ? String(data.comment) : null,
        p_cash_desk_id: data.cash_desk_id,
        p_created_by_user_id: Number(userId),
        p_idempotency_key: String(idempotencyKey),
        p_currency: String(data.currency || 'USD'),
        p_payer_name: data.payer_name ? String(data.payer_name) : null,
        p_amount_tjs: data.amount_tjs !== undefined && data.amount_tjs !== null ? Number(data.amount_tjs) : null,
        p_amount_usd: data.amount_usd !== undefined && data.amount_usd !== null ? Number(data.amount_usd) : null,
        p_exchange_rate: data.exchange_rate !== undefined && data.exchange_rate !== null ? Number(data.exchange_rate) : null
      });

      if (!rpcErr && rpcResult && rpcResult.length > 0) {
        const resRow = rpcResult[0];
        isDuplicate = Boolean(resRow.is_duplicate);
        const { data: pData } = await db.from('payments').select('*').eq('id', resRow.payment_id).single();
        paymentRecord = pData;

        const fullDeal = await this.getDealById(dealId);
        return {
          ...fullDeal,
          payment: paymentRecord,
          isDuplicate
        };
      }

      if (rpcErr && (rpcErr.code === '42883' || rpcErr.message?.includes('function') || rpcErr.message?.includes('does not exist'))) {
        // Миграция 018 еще не применена в окружении — фолбэк с проверкой по idempotency_key
        return this.recordPaymentFallback(dealId, data, userId);
      } else if (rpcErr) {
        throw new AppError(rpcErr.message || 'Ошибка атомарного проведения ПКО', 400);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      return this.recordPaymentFallback(dealId, data, userId);
    }

    const fullDeal = await this.getDealById(dealId);
    return {
      ...fullDeal,
      payment: paymentRecord,
      isDuplicate
    };
  }

  static async recordPaymentFallback(dealId, data, userId) {
    const db = getDB();
    const now = new Date().toISOString();
    const paymentDate = data.payment_date || now.split('T')[0];
    const amountMinor = data.amount_minor;
    const idempotencyKey = data.idempotency_key || null;

    const { data: deal } = await db.from('deals').select('*').eq('id', dealId).single();
    if (!deal) throw new AppError('Сделка не найдена', 404);

    const settlementMethod = (data.settlement_method || 'CASH').toUpperCase();
    if (settlementMethod === 'INTERNAL_TRANSFER' || settlementMethod === 'CONVERSION') {
      throw new AppError('Внутренние перемещения и конвертации создаются через специальные разделы', 400);
    }

    if (settlementMethod === 'CASH' && !data.cash_desk_id) {
      throw new AppError('Касса получения средств обязательна для выбора', 400, 'CASH_DESK_REQUIRED');
    }

    if (idempotencyKey) {
      const { data: existingPayment } = await db
        .from('payments')
        .select('*')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (existingPayment) {
        const fullDeal = await this.getDealById(dealId);
        return {
          ...fullDeal,
          payment: existingPayment,
          isDuplicate: true
        };
      }
    }

    let createdPayment = null;
    try {
      const { data: inserted, error: insErr } = await db.from('payments').insert([{
        deal_id: dealId,
        schedule_id: data.schedule_id || null,
        amount_minor: amountMinor,
        amount_tjs: data.amount_tjs ? Number(data.amount_tjs) : null,
        amount_usd: data.amount_usd ? Number(data.amount_usd) : null,
        exchange_rate: data.exchange_rate ? Number(data.exchange_rate) : null,
        payment_date: paymentDate,
        method: data.method || 'CASH',
        settlement_method: settlementMethod,
        reference: data.reference || null,
        comment: data.comment || null,
        cash_desk_id: data.cash_desk_id || null,
        created_by_user_id: userId,
        idempotency_key: idempotencyKey,
        created_at: now
      }]).select().single();

      if (insErr) {
        if (insErr.code === '23505' || insErr.message?.includes('duplicate key') || insErr.message?.includes('idempotency_key')) {
          if (idempotencyKey) {
            const { data: existing } = await db.from('payments').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
            if (existing) {
              const fullDeal = await this.getDealById(dealId);
              return {
                ...fullDeal,
                payment: existing,
                isDuplicate: true
              };
            }
          }
        }
        throw insErr;
      }

      createdPayment = inserted;
    } catch (err) {
      if (idempotencyKey) {
        const { data: existing } = await db.from('payments').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
        if (existing) {
          const fullDeal = await this.getDealById(dealId);
          return {
            ...fullDeal,
            payment: existing,
            isDuplicate: true
          };
        }
      }
      throw err;
    }

    if (data.schedule_id && createdPayment) {
      const { data: schedule } = await db.from('deal_payment_schedules').select('*').eq('id', data.schedule_id).single();
      if (schedule) {
        const newPaid = (schedule.paid_amount_minor || 0) + amountMinor;
        const newStatus = newPaid >= schedule.amount_minor ? 'PAID' : 'PARTIAL';
        await db.from('deal_payment_schedules').update({ paid_amount_minor: newPaid, status: newStatus, updated_at: now }).eq('id', data.schedule_id);
      }
    }

    const fullDeal = await this.getDealById(dealId);
    return {
      ...fullDeal,
      payment: createdPayment,
      isDuplicate: false
    };
  }

  static async getAvailableUnits(projectId) {
    const db = getDB();
    let query = db.from('units').select(`
      id, unit_number, unit_kind, rooms, area_m2_x100, price_per_m2_minor, manual_total_price_minor, status,
      floors ( floor_number, name, sections ( name, buildings ( name, projects ( id, name, currency ) ) ) ),
      layout_types ( id, name, code, image_path, technical_plan_path, furnished_plan_path )
    `).eq('status', 'AVAILABLE').is('archived_at', null);

    const { data, error } = await query;
    if (error) throw error;

    let units = data;
    if (projectId && projectId !== 'ALL') {
      units = units.filter(u => u.floors?.sections?.buildings?.projects?.id == projectId);
    }

    return units.map(u => {
      const p = u.floors?.sections?.buildings?.projects || {};
      return {
        id: u.id,
        unit_number: u.unit_number,
        unit_kind: u.unit_kind || 'APARTMENT',
        rooms: u.rooms,
        area_m2_x100: u.area_m2_x100,
        price_per_m2_minor: u.price_per_m2_minor,
        manual_total_price_minor: u.manual_total_price_minor,
        status: u.status,
        floor_number: u.floors?.floor_number,
        floor_name: u.floors?.name,
        section_name: u.floors?.sections?.name,
        building_name: u.floors?.sections?.buildings?.name,
        project_id: p.id,
        project_name: p.name,
        project_currency: p.currency,
        layout_id: u.layout_types?.id,
        layout_name: u.layout_types?.name,
        layout_code: u.layout_types?.code,
        layout_image_path: u.layout_types?.image_path,
        technical_plan_path: u.layout_types?.technical_plan_path,
        furnished_plan_path: u.layout_types?.furnished_plan_path
      };
    });
  }

  static async getAmendmentHistory(id) {
    const { data, error } = await getServiceDB().from('deal_audit_logs')
      .select('id, user_id, changes_json, created_at').eq('deal_id', id)
      .eq('action', 'AMEND_CONTRACT').order('created_at', { ascending: false }).limit(50);
    if (error) throw error;
    return data || [];
  }

  static async amendDeal(id, data, userId) {
    const amendment = validateAmendment(data);
    const { error } = await getServiceDB().rpc('amend_deal_atomic', {
      p_deal_id: Number(id), p_user_id: Number(userId), p_amendment: amendment
    });
    if (error) {
      const message = error.message || 'Не удалось изменить договор';
      if (message.includes('DEAL_NOT_FOUND')) throw new AppError('Сделка не найдена', 404);
      if (/STALE_DEAL|UNIT_UNAVAILABLE/.test(message) || error.code === '23505') {
        throw new AppError('Договор или квартира изменились. Обновите карточку и повторите выбор.', 409);
      }
      if (message.includes('AMENDMENT_INVALID')) throw new AppError(message.split('AMENDMENT_INVALID:')[1]?.trim() || message, 400);
      // No non-atomic fallback: a missing migration or database failure must not write anything.
      throw new AppError('Изменение договора недоступно. Проверьте миграцию amend_deal_atomic и настройки сервера.', 503);
    }
    return this.getDealById(id);
  }

  /**
   * Changes the installment type of an existing contract. Months that already received money stay
   * as they are; the database recalculates only unpaid months and keeps the contract total.
   */
  static async changeInstallmentType(id, data, userId) {
    const changes = prepareInstallmentTypeChange(data);
    const { error } = await getServiceDB().rpc('change_installment_type_atomic', {
      p_deal_id: Number(id), p_user_id: Number(userId), p_changes: changes
    });
    if (error) {
      const message = error.message || '';
      if (message.includes('DEAL_NOT_FOUND')) throw new AppError('Сделка не найдена', 404);
      if (message.includes('STALE_DEAL')) throw new AppError('Сделка изменена другим пользователем. Откройте её заново.', 409);
      if (message.includes('TYPE_CHANGE_INVALID')) throw new AppError(message.split('TYPE_CHANGE_INVALID:')[1]?.trim() || 'Не удалось изменить тип рассрочки', 400);
      throw new AppError('Смена типа рассрочки недоступна. Проверьте миграцию change_installment_type_atomic.', 503);
    }
    return this.getDealById(id);
  }

  static async updateDeal(id, data, userId) {
    const db = getDB();
    const now = new Date().toISOString();

    const { data: existingDeal } = await db.from('deals').select('*').eq('id', id).single();
    if (!existingDeal) throw new AppError('Сделка не найдена', 404);

    const hasVehicleUpdate = data.vehicle_details !== undefined;
    const vehicleDetails = hasVehicleUpdate ? validateVehicleDetails(data.vehicle_details) : undefined;
    if (hasVehicleUpdate && (data.payment_type || existingDeal.payment_type) !== 'PARTIAL_BARTER') throw new AppError('Данные автомобиля доступны для сделки «Бартер + Доплата»', 400);

    // 1. Paid deal protection check
    const { count: paymentsCount } = await db.from('payments').select('*', { count: 'exact', head: true }).eq('deal_id', id);
    const hasPaidPayments = (paymentsCount || 0) > 0;

    // Only HYBRID keeps a custom shape; INCREASING_BALANCE is annuity-based and may be rebuilt equally.
    const keepsCustomSchedule = existingDeal.installment_type === 'HYBRID';
    // Correct the agreed term atomically without changing receipt history or contract price.
    if ((data.first_payment_date !== undefined || data.installment_interval_months !== undefined || (hasPaidPayments && data.installment_months !== undefined && Number(data.installment_months) !== Number(existingDeal.installment_months))) && existingDeal.payment_type === 'INSTALLMENT') {
      if (keepsCustomSchedule) throw new AppError('Срок и даты гибридного графика пока меняются только через новый график. Перестройка равными платежами отключена, чтобы не потерять доплаты.', 400);
      const months = Number(data.installment_months ?? existingDeal.installment_months);
      if (!Number.isInteger(months) || months < 1 || months > 60) throw new AppError('Укажите срок рассрочки от 1 до 60 месяцев', 400);
      const { error } = await getServiceDB().rpc('correct_installment_term_atomic', {
        p_deal_id: Number(id), p_user_id: Number(userId), p_changes: { ...data, installment_months: months }
      });
      if (error) throw new AppError(error.message?.includes('STALE_DEAL') ? 'Сделка изменена другим пользователем. Откройте её заново.' : (error.message || 'Не удалось изменить срок рассрочки'), error.message?.includes('STALE_DEAL') ? 409 : 400);
      return this.getDealById(id);
    }

    const financialKeys = ['base_price_minor', 'discount_minor', 'final_price_minor', 'deal_price_per_m2_minor', 'down_payment_minor', 'installment_months', 'exchange_rate', 'payment_type'];
    const containsFinancialUpdate = financialKeys.some(k => data[k] !== undefined);

    if (hasPaidPayments && containsFinancialUpdate) {
      throw new AppError('Запрещено изменять финансовые условия сделки, по которой уже проведены фактические платежи', 400);
    }

    const updatesJson = {};
    if (hasVehicleUpdate) updatesJson.vehicle_details = vehicleDetails;
    if (data.status !== undefined) updatesJson.status = data.status;
    if (data.deal_date !== undefined) updatesJson.deal_date = data.deal_date;
    if (data.contract_number !== undefined) updatesJson.contract_number = data.contract_number;
    if (data.responsible_user_id !== undefined) updatesJson.responsible_user_id = data.responsible_user_id ? parseInt(data.responsible_user_id, 10) : null;
    if (data.reservation_expires_at !== undefined) updatesJson.reservation_expires_at = data.reservation_expires_at;
    if (data.payment_type !== undefined) updatesJson.payment_type = data.payment_type;
    if (data.installment_months !== undefined) updatesJson.installment_months = parseInt(data.installment_months, 10) || 0;
    if (data.barter_description !== undefined) updatesJson.barter_description = data.barter_description;
    if (data.barter_amount_minor !== undefined) updatesJson.barter_amount_minor = parseInt(data.barter_amount_minor, 10) || 0;
    if (data.base_price_minor !== undefined) updatesJson.base_price_minor = parseInt(data.base_price_minor, 10);
    if (data.discount_minor !== undefined) updatesJson.discount_minor = parseInt(data.discount_minor, 10) || 0;
    if (data.final_price_minor !== undefined) updatesJson.final_price_minor = parseInt(data.final_price_minor, 10);
    if (data.deal_price_per_m2_minor !== undefined) updatesJson.deal_price_per_m2_minor = parseInt(data.deal_price_per_m2_minor, 10);
    if (data.down_payment_minor !== undefined) updatesJson.down_payment_minor = parseInt(data.down_payment_minor, 10) || 0;
    if (data.exchange_rate !== undefined) updatesJson.exchange_rate = data.exchange_rate ? parseFloat(data.exchange_rate) : null;

    let leadUpdatesJson = null;
    if (data.lead_name || data.lead_phone || data.passport_series || data.passport_number || data.inn) {
      leadUpdatesJson = {};
      if (data.lead_name) leadUpdatesJson.full_name = data.lead_name;
      if (data.lead_phone) leadUpdatesJson.phone = data.lead_phone;
      if (data.passport_series !== undefined) leadUpdatesJson.passport_series = data.passport_series;
      if (data.passport_number !== undefined) leadUpdatesJson.passport_number = data.passport_number;
      if (data.inn !== undefined) leadUpdatesJson.inn = data.inn ? String(data.inn).trim() : null;
    }

    let schedulesJson = null;
    if (data.schedules && Array.isArray(data.schedules)) {
      schedulesJson = data.schedules.map((s, i) => ({
        payment_number: i + 1,
        due_date: s.due_date,
        amount_minor: parseInt(s.amount_minor, 10),
        paid_amount_minor: parseInt(s.paid_amount_minor || 0, 10),
        status: s.status || 'UPCOMING'
      }));
    } else if (
      !hasPaidPayments &&
      (data.final_price_minor !== undefined || data.down_payment_minor !== undefined || data.installment_months !== undefined || data.payment_type !== undefined) &&
      ((updatesJson.payment_type || existingDeal.payment_type) === 'INSTALLMENT')
    ) {
      if (keepsCustomSchedule) throw new AppError('У сделки гибридный график: равными платежами его пересчитать нельзя. Передайте новый график целиком.', 400);
      const finalPrice = updatesJson.final_price_minor !== undefined ? updatesJson.final_price_minor : existingDeal.final_price_minor;
      const downPmt = updatesJson.down_payment_minor !== undefined ? updatesJson.down_payment_minor : existingDeal.down_payment_minor;
      const months = updatesJson.installment_months !== undefined ? updatesJson.installment_months : existingDeal.installment_months;
      const dDate = updatesJson.deal_date || existingDeal.deal_date || now.split('T')[0];

      if (months > 0 && finalPrice > downPmt) {
        const remainingMinor = finalPrice - downPmt;
        const monthlyMinor = Math.floor(remainingMinor / months);
        const remainderMinor = remainingMinor - (monthlyMinor * months);

        schedulesJson = [];
        const startDate = new Date(dDate);

        for (let i = 1; i <= months; i++) {
          const dueDate = new Date(startDate);
          dueDate.setMonth(dueDate.getMonth() + i);

          const paymentAmount = (i <= remainderMinor) ? monthlyMinor + 1 : monthlyMinor;
          schedulesJson.push({
            payment_number: i,
            due_date: dueDate.toISOString().split('T')[0],
            amount_minor: paymentAmount,
            paid_amount_minor: 0,
            status: 'UPCOMING'
          });
        }
      }
    }

    // Vehicle edits must commit with metadata and audit, or leave the contract untouched.
    if (hasVehicleUpdate) {
      const { error } = await getServiceDB().rpc('update_deal_vehicle_atomic', {
        p_deal_id: Number(id), p_user_id: Number(userId), p_updates_json: updatesJson,
        p_lead_updates_json: leadUpdatesJson, p_schedules_json: schedulesJson
      });
      if (error) throw new AppError(error.message || 'Не удалось сохранить данные автомобиля', 400);
      return this.getDealById(id);
    }

    // Try calling atomic Postgres RPC
    try {
      const { data: rpcRes, error: rpcErr } = await db.rpc('update_deal_atomic', {
        p_deal_id: Number(id),
        p_user_id: Number(userId),
        p_updates_json: updatesJson,
        p_lead_updates_json: leadUpdatesJson,
        p_schedules_json: schedulesJson
      });

      if (!rpcErr) {
        return this.getDealById(id);
      }
      if (rpcErr && rpcErr.message?.includes('PAID_DEAL_FINANCIAL_EDIT_BLOCKED')) {
        throw new AppError('Запрещено изменять финансовые условия сделки, по которой уже проведены фактические платежи', 400);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err?.message?.includes('PAID_DEAL_FINANCIAL_EDIT_BLOCKED')) {
        throw new AppError('Запрещено изменять финансовые условия сделки, по которой уже проведены фактические платежи', 400);
      }
    }

    // Fallback JS-level execution with audit logging
    const { error: updateErr } = await db.from('deals').update({ ...updatesJson, updated_at: now }).eq('id', id);
    if (updateErr) throw updateErr;

    if (leadUpdatesJson) {
      await db.from('leads').update({ ...leadUpdatesJson, updated_at: now }).eq('id', existingDeal.lead_id);
    }

    if (schedulesJson !== null) {
      await db.from('deal_payment_schedules').delete().eq('deal_id', id);
      if (schedulesJson.length > 0) {
        const inserts = schedulesJson.map(s => ({
          deal_id: id,
          payment_number: s.payment_number,
          due_date: s.due_date,
          amount_minor: s.amount_minor,
          paid_amount_minor: s.paid_amount_minor || 0,
          status: s.status || 'UPCOMING',
          created_at: now,
          updated_at: now
        }));
        await db.from('deal_payment_schedules').insert(inserts);
      }
    }

    // Insert audit log
    try {
      await db.from('deal_audit_logs').insert([{
        deal_id: id,
        user_id: userId,
        action: 'UPDATE_DEAL',
        changes_json: { old: existingDeal, updates: updatesJson },
        created_at: now
      }]);
    } catch (auditErr) {
      console.warn('Failed to insert deal audit log:', auditErr);
    }

    // Dispatch RESERVATION_CREATED if status transitioned to RESERVED
    if (updatesJson.status === 'RESERVED' && existingDeal.status !== 'RESERVED') {
      NotificationsService.notifyReservationCreated({
        id: id,
        contract_number: updatesJson.contract_number || existingDeal.contract_number,
        unit_number: existingDeal.units?.unit_number,
        responsible_user_id: updatesJson.responsible_user_id || existingDeal.responsible_user_id
      }).catch(err => {
        console.warn('Failed to dispatch RESERVATION_CREATED notification on update:', err);
      });
    }

    return this.getDealById(id);
  }

  static async getPaymentById(paymentId) {
    if (!paymentId) return null;
    const db = getDB();
    const { data, error } = await db.from('payments').select('*').eq('id', paymentId).maybeSingle();
    if (error && error.code !== 'PGRST116') throw error;
    return data || null;
  }

  static async getLatestPaymentByDealId(dealId) {
    if (!dealId) return null;
    const db = getDB();
    const { data, error } = await db.from('payments')
      .select('*')
      .eq('deal_id', dealId)
      .neq('status', 'VOIDED')
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error && error.code !== 'PGRST116') throw error;
    return data || null;
  }
}


