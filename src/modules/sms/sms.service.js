import { getDB } from '../../db/connection.js';
import { normalizeSmsLanguage, resolveSmsTemplateLanguage } from './smsLanguages.js';
import { PayomSmsProvider } from './sms.provider.js';
import { SmsRepository } from './sms.repository.js';
import { LeadsRepository } from '../leads/leads.repository.js';
import { DealsRepository } from '../deals/deals.repository.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { normalizePhoneNumber } from '../../utils/phoneNormalizer.js';
import { parseOptionalBigInt } from '../../utils/idNormalizer.js';
import { getBusinessDate, getBusinessDateTime } from '../../utils/businessTime.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { NotificationsService } from '../notifications/notifications.service.js';

function formatDateDDMMYYYY(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return dateStr;
  const trimmed = dateStr.trim().split('T')[0];
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const [, yyyy, mm, dd] = match;
    return `${dd}.${mm}.${yyyy}`;
  }
  return dateStr;
}

export class SmsService {
  constructor(smsProvider = new PayomSmsProvider()) {
    this.provider = smsProvider;
  }

  /**
   * Authoritative helper to calculate meeting context according to V1.4 rules:
   * - Must belong to targetClientId.
   * - Task status must be OPEN (not COMPLETED, not CANCELLED).
   * - Must be a MEETING or title containing 'встреч'.
   * - Must have a valid due_date.
   * - Must be CURRENT OR FUTURE relative to Asia/Dushanbe business datetime (due_date + due_time >= now).
   * - Nearest future meeting is selected (due_date ASC, due_time ASC).
   */
  async calculateMeetingContext(targetClientId, taskId = null, nowInput = null) {
    const { dateStr: todayStr, timeStr: currentTimeStr } = getBusinessDateTime(nowInput);

    if (taskId) {
      const task = await TasksRepository.findById(taskId);
      if (!task) {
        return { task: null, reason: 'Для клиента не найдена указанная встреча' };
      }
      if (targetClientId && parseOptionalBigInt(task.lead_id) !== parseOptionalBigInt(targetClientId)) {
        return { task: null, reason: 'Встреча не принадлежит указанному клиенту' };
      }
      if (task.status !== 'OPEN') {
        return { task: null, reason: 'Указанная встреча уже завершена или отменена' };
      }
      const isMeeting = task.type === 'MEETING' || (task.title && task.title.toLowerCase().includes('встреч'));
      if (!isMeeting) {
        return { task: null, reason: 'Задача не является встречей' };
      }
      const meetingDate = task.due_date || (task.due_at ? task.due_at.split('T')[0] : '');
      const meetingTime = task.due_time || (task.due_at && task.due_at.includes('T') ? task.due_at.split('T')[1].slice(0, 5) : '10:00');
      if (!meetingDate) {
        return { task: null, reason: 'Для встречи не указана дата' };
      }
      if (meetingDate < todayStr || (meetingDate === todayStr && meetingTime < currentTimeStr)) {
        return { task: null, reason: 'Дата встречи уже прошла' };
      }
      return { task, meetingDate, meetingTime, reason: null };
    } else if (targetClientId) {
      let tasks = [];
      try {
        tasks = await TasksRepository.findAll({ assignedUserId: 'ALL' });
      } catch (e) {
        tasks = [];
      }
      const clientMeetings = tasks.filter((t) => {
        if (parseOptionalBigInt(t.lead_id) !== parseOptionalBigInt(targetClientId)) return false;
        if (t.status !== 'OPEN') return false;
        const isMeeting = t.type === 'MEETING' || (t.title && t.title.toLowerCase().includes('встреч'));
        if (!isMeeting) return false;

        const meetingDate = t.due_date || (t.due_at ? t.due_at.split('T')[0] : '');
        const meetingTime = t.due_time || (t.due_at && t.due_at.includes('T') ? t.due_at.split('T')[1].slice(0, 5) : '10:00');
        if (!meetingDate) return false;

        if (meetingDate < todayStr || (meetingDate === todayStr && meetingTime < currentTimeStr)) {
          return false; // Past meeting!
        }
        return true;
      });

      if (clientMeetings.length === 0) {
        return { task: null, reason: 'Нет предстоящей запланированной встречи' };
      }

      // Sort by due_date ASC, due_time ASC
      clientMeetings.sort((a, b) => {
        const dateA = a.due_date || (a.due_at ? a.due_at.split('T')[0] : '');
        const dateB = b.due_date || (b.due_at ? b.due_at.split('T')[0] : '');
        if (dateA !== dateB) return dateA.localeCompare(dateB);

        const timeA = a.due_time || (a.due_at && a.due_at.includes('T') ? a.due_at.split('T')[1].slice(0, 5) : '10:00');
        const timeB = b.due_time || (b.due_at && b.due_at.includes('T') ? b.due_at.split('T')[1].slice(0, 5) : '10:00');
        return timeA.localeCompare(timeB);
      });

      const nearestTask = clientMeetings[0];
      const meetingDate = nearestTask.due_date || (nearestTask.due_at ? nearestTask.due_at.split('T')[0] : '');
      const meetingTime = nearestTask.due_time || (nearestTask.due_at && nearestTask.due_at.includes('T') ? nearestTask.due_at.split('T')[1].slice(0, 5) : '10:00');

      return { task: nearestTask, meetingDate, meetingTime, reason: null };
    }

    return { task: null, reason: 'Контекст клиента обязателен для шаблона встречи' };
  }

  /**
   * Helper to calculate deal payment schedule data according to CRM ground truth FIFO rules:
   * - overdue_amount: SUM(amount_minor - paid_amount_minor) for schedules with due_date < today and unpaid balance > 0.
   * - remaining_balance: final_price_minor - total_paid_minor.
   * - next_schedule: single schedule row with due_date >= today and unpaid balance > 0 (sorted by due_date ASC, payment_number ASC).
   */
  async calculateDealContext(dealId, todayStr) {
    const deal = await DealsRepository.getDealById(dealId);
    if (!deal) return null;

    const today = getBusinessDate(todayStr);
    const rawSchedules = deal.schedules || deal.deal_payment_schedules || [];

    // Filter overdue schedules: due_date < today AND remaining unpaid > 0
    const overdueSchedules = rawSchedules.filter((s) => {
      const planned = s.amount_minor || 0;
      const paid = s.paid_amount_minor || 0;
      return s.due_date < today && planned - paid > 0;
    });

    const overdueMinor = overdueSchedules.reduce((sum, s) => {
      const planned = s.amount_minor || 0;
      const paid = s.paid_amount_minor || 0;
      return sum + Math.max(0, planned - paid);
    }, 0);

    const activePayments = (deal.payments || []).filter((p) => p.status !== 'VOIDED');
    const totalPaidMinor = activePayments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);
    const finalPriceMinor = deal.final_price_minor || 0;
    const remainingBalanceMinor = Math.max(0, finalPriceMinor - totalPaidMinor);

    // Unpaid schedules for PAYMENT_REMINDER (future/today only: due_date >= today)
    const unpaidSchedules = [...rawSchedules]
      .filter((s) => (s.amount_minor || 0) - (s.paid_amount_minor || 0) > 0);

    const upcomingSchedules = unpaidSchedules
      .filter((s) => s.due_date >= today)
      .sort((a, b) => {
        if (a.due_date !== b.due_date) return a.due_date.localeCompare(b.due_date);
        return (a.payment_number || 0) - (b.payment_number || 0);
      });

    const nextSchedule = upcomingSchedules[0] || null;

    const rawCurrency = deal.currency || deal.project_currency || deal.units?.floors?.sections?.buildings?.projects?.currency || null;
    const ALLOWED_CURRENCIES = ['USD', 'TJS', 'RUB'];
    const currency = (rawCurrency && typeof rawCurrency === 'string' && ALLOWED_CURRENCIES.includes(rawCurrency.trim().toUpperCase()))
      ? rawCurrency.trim().toUpperCase()
      : null;

    const areaM2X100 = deal.units?.area_m2_x100 || deal.area_m2_x100 || 0;
    const apartmentAreaFormatted = areaM2X100 > 0 ? (areaM2X100 / 100).toString().replace('.', ',') : '';

    return {
      deal,
      currency,
      overdueMinor,
      overdueAmountFormatted: (overdueMinor / 100).toLocaleString('ru-RU'),
      totalPaidMinor,
      totalPaidFormatted: (totalPaidMinor / 100).toLocaleString('ru-RU'),
      finalPriceMinor,
      contractTotalFormatted: (finalPriceMinor / 100).toLocaleString('ru-RU'),
      remainingBalanceMinor,
      remainingBalanceFormatted: (remainingBalanceMinor / 100).toLocaleString('ru-RU'),
      apartmentAreaFormatted,
      nextSchedule: nextSchedule
        ? {
            id: nextSchedule.id,
            payment_number: nextSchedule.payment_number,
            due_date: nextSchedule.due_date,
            amount_minor: nextSchedule.amount_minor,
            paid_amount_minor: nextSchedule.paid_amount_minor,
            unpaid_amount_minor: Math.max(0, (nextSchedule.amount_minor || 0) - (nextSchedule.paid_amount_minor || 0)),
            paymentAmountFormatted: (
              Math.max(0, (nextSchedule.amount_minor || 0) - (nextSchedule.paid_amount_minor || 0)) / 100
            ).toLocaleString('ru-RU')
          }
        : null
    };
  }

  /**
   * Authoritative helper to calculate payment context for PAYMENT_RECEIVED template.
   * - Fetches payment by paymentId (or latest active payment for dealId).
   * - Validates payment exists, is not VOIDED, belongs to dealId, and deal belongs to targetClientId.
   * - Re-reads post-commit deal state.
   */
  async calculatePaymentContext(paymentId = null, dealId = null, targetClientId = null) {
    const normPaymentId = parseOptionalBigInt(paymentId);
    const normDealId = parseOptionalBigInt(dealId);

    let paymentRecord = null;
    try {
      if (normPaymentId) {
        paymentRecord = await DealsRepository.getPaymentById(normPaymentId);
      }
      if (!paymentRecord && normDealId) {
        paymentRecord = await DealsRepository.getLatestPaymentByDealId(normDealId);
      }
    } catch (e) {
      paymentRecord = null;
    }

    if (!paymentRecord) {
      return { payment: null, reason: 'Платёж не найден' };
    }

    if (paymentRecord.status === 'VOIDED') {
      return { payment: null, reason: 'Платёж был аннулирован' };
    }

    const effectiveDealId = parseOptionalBigInt(paymentRecord.deal_id);
    if (normDealId && effectiveDealId !== normDealId) {
      return { payment: null, reason: 'Платёж не относится к указанной сделке' };
    }

    const deal = await DealsRepository.getDealById(effectiveDealId);
    if (!deal) {
      return { payment: null, reason: 'Сделка не найдена' };
    }

    if (targetClientId && parseOptionalBigInt(deal.lead_id) !== parseOptionalBigInt(targetClientId)) {
      return { payment: null, reason: 'Сделка не принадлежит указанному клиенту' };
    }

    const activePayments = (deal.payments || []).filter((p) => p.status !== 'VOIDED');
    const totalPaidMinor = activePayments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);
    const finalPriceMinor = deal.final_price_minor || 0;
    const remainingBalanceMinor = Math.max(0, finalPriceMinor - totalPaidMinor);

    const contractCurrency = (deal.currency || deal.project_currency || 'USD').toUpperCase();
    const ledgerCurrency = (paymentRecord.currency || contractCurrency).toUpperCase();

    const isMultiCurrency = Number(paymentRecord.amount_tjs) > 0 && Number(paymentRecord.amount_usd) > 0 && Number(paymentRecord.exchange_rate) > 0;
    // The snapshot amount shown below is TJS; currency on the record is the contract ledger currency.
    const paymentCurrency = isMultiCurrency ? 'TJS' : ledgerCurrency;

    let paymentAmountFormatted = '';
    let paymentEquivalentFormatted = '';
    let exchangeRateFormatted = '';

    if (isMultiCurrency) {
      paymentAmountFormatted = Number(paymentRecord.amount_tjs).toLocaleString('ru-RU');
      paymentEquivalentFormatted = Number(paymentRecord.amount_usd).toLocaleString('ru-RU');
      exchangeRateFormatted = Number(paymentRecord.exchange_rate).toLocaleString('ru-RU');
    } else {
      const pMinor = paymentRecord.amount_minor || (paymentRecord.amount ? Math.round(paymentRecord.amount * 100) : 0);
      paymentAmountFormatted = (pMinor / 100).toLocaleString('ru-RU');
    }

    return {
      payment: paymentRecord,
      deal,
      paymentId: paymentRecord.id,
      paymentCurrency,
      paymentAmountFormatted,
      isMultiCurrency,
      paymentEquivalentFormatted,
      exchangeRateFormatted,
      contractCurrency,
      totalPaidMinor,
      totalPaidFormatted: (totalPaidMinor / 100).toLocaleString('ru-RU'),
      remainingBalanceMinor,
      remainingBalanceFormatted: (remainingBalanceMinor / 100).toLocaleString('ru-RU'),
      paymentDate: paymentRecord.payment_date || (paymentRecord.created_at ? paymentRecord.created_at.split('T')[0] : '')
    };
  }

  /**
   * Authoritative server-side template availability endpoint logic.
   * Returns [{ code, name, available, reason }] without performing DB writes or SMS sends.
   */
  async getTemplateAvailability({
    clientId = null,
    dealId = null,
    paymentId = null,
    taskId = null,
    meetingId = null,
    todayStr = null,
    language = null
  }) {
    const normClientId = parseOptionalBigInt(clientId);
    const normDealId = parseOptionalBigInt(dealId);
    const normPaymentId = parseOptionalBigInt(paymentId);
    const normTaskId = parseOptionalBigInt(taskId || meetingId);

    const templates = await SmsRepository.getTemplates();
    const activeTemplates = templates.filter((t) => t.is_active);

    let targetClientId = normClientId;
    if (!targetClientId && normDealId) {
      const dealObj = await DealsRepository.getDealById(normDealId);
      if (dealObj) targetClientId = parseOptionalBigInt(dealObj.lead_id);
    } else if (!targetClientId && normTaskId) {
      const taskObj = await TasksRepository.findById(normTaskId);
      if (taskObj) targetClientId = parseOptionalBigInt(taskObj.lead_id);
    }

    let lead = null;
    if (targetClientId) {
      try {
        lead = await LeadsRepository.findById(targetClientId);
      } catch (e) {
        lead = null;
      }
    }

    const meetingCtx = await this.calculateMeetingContext(targetClientId, normTaskId, todayStr);
    let dealCtx = null;
    if (normDealId) {
      try {
        dealCtx = await this.calculateDealContext(normDealId, todayStr);
      } catch (e) {
        dealCtx = null;
      }
    }

    const result = [];

    for (const tmpl of activeTemplates) {
      const code = tmpl.code;
      let available = true;
      let reason = null;

      if (code === 'CLIENT_WELCOME' || code === 'BIRTHDAY') {
        if (!lead) {
          available = false;
          reason = 'Клиент не выбран или не найден';
        } else if (!lead.full_name || !lead.full_name.trim()) {
          available = false;
          reason = 'У клиента не указано ФИО';
        } else if (!lead.phone) {
          available = false;
          reason = 'У клиента не указан телефон';
        }
      } else if (code === 'MEETING_REMINDER') {
        if (!meetingCtx || !meetingCtx.task) {
          available = false;
          reason = meetingCtx?.reason || 'Нет предстоящей запланированной встречи';
        }
      } else if (code === 'DEAL_INFO' || ['RESERVATION_CREATED','RESERVATION_EXPIRING','RESERVATION_CANCELLED','CONTRACT_CREATED','CONTRACT_CHANGED','SCHEDULE_CHANGED','CONTRACT_TERMINATED','CONTRACT_PAID','PAYMENT_CANCELLED'].includes(code)) {
        if (!normDealId || !dealCtx || !dealCtx.deal) {
          available = false;
          reason = 'Сделка не выбрана или не найдена';
        } else if (targetClientId && parseOptionalBigInt(dealCtx.deal.lead_id) !== targetClientId) {
          available = false;
          reason = 'Сделка не принадлежит указанному клиенту';
        }
      } else if (code === 'PAYMENT_REMINDER') {
        if (!normDealId || !dealCtx || !dealCtx.deal) {
          available = false;
          reason = 'Сделка не выбрана или не найдена';
        } else if (targetClientId && parseOptionalBigInt(dealCtx.deal.lead_id) !== targetClientId) {
          available = false;
          reason = 'Сделка не принадлежит указанному клиенту';
        } else if (!dealCtx.currency) {
          available = false;
          reason = 'Не удалось определить валюту сделки';
        } else if (!dealCtx.nextSchedule) {
          available = false;
          reason = 'Нет предстоящего неоплаченного платежа';
        }
      } else if (code === 'DEBTOR_REMINDER') {
        if (!normDealId || !dealCtx || !dealCtx.deal) {
          available = false;
          reason = 'Сделка не выбрана или не найдена';
        } else if (targetClientId && parseOptionalBigInt(dealCtx.deal.lead_id) !== targetClientId) {
          available = false;
          reason = 'Сделка не принадлежит указанному клиенту';
        } else if (!dealCtx.currency) {
          available = false;
          reason = 'Не удалось определить валюту сделки';
        } else if (dealCtx.overdueMinor <= 0) {
          available = false;
          reason = 'Просроченная задолженность отсутствует';
        }
      } else if (code === 'PAYMENT_RECEIVED') {
        const payCtx = await this.calculatePaymentContext(normPaymentId, normDealId, targetClientId);
        if (!payCtx || !payCtx.payment) {
          available = false;
          reason = payCtx?.reason || 'Платёж не найден для данной сделки';
        }
      }

      result.push({
        code,
        name: tmpl.name,
        available,
        reason
      });
    }

    return { templates: result };
  }

  /**
   * Single authoritative server-side template resolver used by preview and send.
   */
  async resolveTemplate({
    templateCode = null,
    text = null,
    clientId = null,
    dealId = null,
    paymentId = null,
    taskId = null,
    meetingId = null,
    todayStr = null,
    language = null
  }) {
    const normClientId = parseOptionalBigInt(clientId);
    const normDealId = parseOptionalBigInt(dealId);
    const normPaymentId = parseOptionalBigInt(paymentId);
    const normTaskId = parseOptionalBigInt(taskId || meetingId);

    let templateText = text;
    let code = templateCode;
    let tmplObj = null;

    // 1. If template code is specified and not CUSTOM_MESSAGE, fetch canonical template text from DB
    if (code && code !== 'CUSTOM_MESSAGE') {
      const templates = await SmsRepository.getTemplates();
      tmplObj = templates.find((t) => t.code === code && t.is_active);
      if (tmplObj) {
        templateText = language ? resolveSmsTemplateLanguage({ code, language: normalizeSmsLanguage(language), russianText: tmplObj.text }) : tmplObj.text;
      } else if (!templateText) {
        throw new AppError(`Шаблон ${code} не найден или неактивен`, 404);
      }
    }

    if (!templateText || typeof templateText !== 'string' || !templateText.trim()) {
      throw new AppError('Текст шаблона не может быть пустым', 400);
    }

    let resolvedText = templateText.trim();

    // 2. Fetch Lead Context if clientId is present or can be resolved from deal/task/payment
    let lead = null;
    let targetClientId = normClientId;

    if (!targetClientId && normDealId) {
      const dealObj = await DealsRepository.getDealById(normDealId);
      if (dealObj) targetClientId = parseOptionalBigInt(dealObj.lead_id);
    } else if (!targetClientId && normTaskId) {
      const taskObj = await TasksRepository.findById(normTaskId);
      if (taskObj) targetClientId = parseOptionalBigInt(taskObj.lead_id);
    }

    if (targetClientId) {
      try {
        lead = await LeadsRepository.findById(targetClientId);
      } catch (e) {
        lead = null;
      }
      if (!lead && (code === 'CLIENT_WELCOME' || code === 'MEETING_REMINDER' || code === 'DEAL_INFO' || code === 'PAYMENT_REMINDER' || code === 'DEBTOR_REMINDER')) {
        throw new AppError(`Клиент с ID ${targetClientId} не найден`, 404);
      }
    }

    const clientName = lead ? lead.full_name : '';
    resolvedText = resolvedText.replace(/\{\{\s*client_name\s*\}\}/g, clientName);
    resolvedText = resolvedText.replace(/\{\{\s*customerName\s*\}\}/g, clientName);

    // 3. Resolve Meeting Context (MEETING_REMINDER)
    const requiresMeetingContext =
      code === 'MEETING_REMINDER' ||
      (normTaskId && (resolvedText.includes('{{meeting_date}}') || resolvedText.includes('{{meeting_time}}')));

    if (code === 'MEETING_REMINDER') {
      if (!normTaskId && !targetClientId) {
        throw new AppError('Контекст клиента обязателен для шаблона встречи', 400);
      }
    }

    if (requiresMeetingContext || (code === 'MEETING_REMINDER' && targetClientId)) {
      const meetingCtx = await this.calculateMeetingContext(targetClientId, normTaskId, todayStr);
      if (!meetingCtx || !meetingCtx.task) {
        throw new AppError(meetingCtx?.reason || 'Для клиента не найдена запланированная встреча', 400);
      }
      resolvedText = resolvedText.replace(/\{\{\s*meeting_date\s*\}\}/g, formatDateDDMMYYYY(meetingCtx.meetingDate));
      resolvedText = resolvedText.replace(/\{\{\s*meeting_time\s*\}\}/g, meetingCtx.meetingTime);
    }

    // 4. Resolve Payment Received Context (PAYMENT_RECEIVED)
    if (code === 'PAYMENT_RECEIVED') {
      if (!normDealId && !normPaymentId) {
        throw new AppError('Контекст сделки или платежа обязателен для шаблона подтверждения оплаты', 400);
      }
    }

    if (code === 'PAYMENT_RECEIVED' || (normPaymentId && (resolvedText.includes('{{payment_amount}}') || resolvedText.includes('{{payment_currency}}')))) {
      const payCtx = await this.calculatePaymentContext(normPaymentId, normDealId, targetClientId);
      if (!payCtx || !payCtx.payment) {
        throw new AppError(payCtx?.reason || 'Платёж не найден для формирования шаблона', 400);
      }

      if (payCtx.isMultiCurrency && code === 'PAYMENT_RECEIVED' && !tmplObj?.customized_at && (!text || text === tmplObj?.text)) {
        // Both languages must show the actual TJS payment, applied exchange rate and USD equivalent.
        // All financial figures come from the same authoritative payment snapshot.
        resolvedText = language === 'tj'
          ? 'Муҳтарам {{client_name}}! Тибқи шартномаи №{{contract_number}} пардохти {{payment_amount}} TJS бо қурби {{exchange_rate}} (баробар ба {{payment_equivalent}} USD) қабул шуд. Ҳамагӣ пардохтшуда: {{total_paid}} USD. Бақия: {{remaining_balance}} USD. Ташаккур! TOZON-PLAZA.'
          : 'Уважаемый(ая) {{client_name}}! По договору №{{contract_number}} принята оплата {{payment_amount}} TJS по курсу {{exchange_rate}} (эквивалент {{payment_equivalent}} USD). Всего оплачено {{total_paid}} USD. Остаток: {{remaining_balance}} USD. Спасибо! TOZON-PLAZA.';
        resolvedText = resolvedText.replace(/\{\{\s*client_name\s*\}\}/g, clientName);
      }

      resolvedText = resolvedText.replace(/\{\{\s*contract_number\s*\}\}/g, payCtx.deal?.contract_number || '');
      resolvedText = resolvedText.replace(/\{\{\s*payment_amount\s*\}\}/g, payCtx.paymentAmountFormatted);
      resolvedText = resolvedText.replace(/\{\{\s*payment_currency\s*\}\}/g, payCtx.paymentCurrency);
      resolvedText = resolvedText.replace(/\{\{\s*exchange_rate\s*\}\}/g, payCtx.exchangeRateFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*payment_equivalent\s*\}\}/g, payCtx.paymentEquivalentFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*total_paid\s*\}\}/g, payCtx.totalPaidFormatted);
      resolvedText = resolvedText.replace(/\{\{\s*remaining_balance\s*\}\}/g, payCtx.remainingBalanceFormatted);
      resolvedText = resolvedText.replace(/\{\{\s*contract_currency\s*\}\}/g, payCtx.contractCurrency);
      resolvedText = resolvedText.replace(/\{\{\s*payment_date\s*\}\}/g, formatDateDDMMYYYY(payCtx.paymentDate));
    }

    // 5. Resolve Deal / Payment / Debtor Context
    if (code === 'DEAL_INFO' || code === 'PAYMENT_REMINDER' || code === 'DEBTOR_REMINDER') {
      if (!normDealId) {
        throw new AppError('Контекст сделки обязателен для данного шаблона', 400);
      }
    }

    const requiresDealContext =
      (code === 'DEAL_INFO' || code === 'PAYMENT_REMINDER' || code === 'DEBTOR_REMINDER') ||
      (code !== 'PAYMENT_RECEIVED' && normDealId && (
        resolvedText.includes('{{contract_number}}') ||
        resolvedText.includes('{{payment_amount}}') ||
        resolvedText.includes('{{overdue_amount}}') ||
        resolvedText.includes('{{currency}}') ||
        resolvedText.includes('{{apartment}}') ||
        resolvedText.includes('{{apartment_area}}') ||
        resolvedText.includes('{{contract_total}}') ||
        resolvedText.includes('{{total_paid}}') ||
        resolvedText.includes('{{remaining_balance}}') ||
        resolvedText.includes('{{project_name}}')
      ));

    if (requiresDealContext && normDealId) {
      const dealContext = await this.calculateDealContext(normDealId, todayStr);
      if (!dealContext || !dealContext.deal) {
        throw new AppError('Сделка не найдена', 404);
      }
      if (targetClientId && parseOptionalBigInt(dealContext.deal.lead_id) !== targetClientId) {
        throw new AppError('Сделка не принадлежит указанному клиенту', 400);
      }

      const deal = dealContext.deal;
      const contractNumber = deal.contract_number || '';
      const apartment = String(deal.unit_number || deal.units?.unit_number || '');
      const projectName = deal.project_name || deal.units?.floors?.sections?.buildings?.projects?.name || 'ЖК TOZON-PLAZA';

      if (code === 'PAYMENT_REMINDER' || (resolvedText.includes('{{payment_amount}}') && code !== 'PAYMENT_RECEIVED')) {
        if (!dealContext.currency) {
          throw new AppError('Не удалось определить валюту сделки', 400);
        }
        if (!dealContext.nextSchedule) {
          throw new AppError('Нет предстоящего неоплаченного платежа', 400);
        }
        resolvedText = resolvedText.replace(/\{\{\s*payment_amount\s*\}\}/g, dealContext.nextSchedule.paymentAmountFormatted);
        resolvedText = resolvedText.replace(/\{\{\s*payment_date\s*\}\}/g, formatDateDDMMYYYY(dealContext.nextSchedule.due_date));
      }

      if (code === 'DEBTOR_REMINDER' || resolvedText.includes('{{overdue_amount}}')) {
        if (!dealContext.currency) {
          throw new AppError('Не удалось определить валюту сделки', 400);
        }
        if (dealContext.overdueMinor <= 0) {
          throw new AppError('Просроченная задолженность отсутствует', 400);
        }
        resolvedText = resolvedText.replace(/\{\{\s*overdue_amount\s*\}\}/g, dealContext.overdueAmountFormatted);
      }

      resolvedText = resolvedText.replace(/\{\{\s*contract_number\s*\}\}/g, contractNumber);
      resolvedText = resolvedText.replace(/\{\{\s*apartment\s*\}\}/g, apartment);
      resolvedText = resolvedText.replace(/\{\{\s*apartment_area\s*\}\}/g, dealContext.apartmentAreaFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*contract_total\s*\}\}/g, dealContext.contractTotalFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*total_paid\s*\}\}/g, dealContext.totalPaidFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*remaining_balance\s*\}\}/g, dealContext.remainingBalanceFormatted || '');
      resolvedText = resolvedText.replace(/\{\{\s*project_name\s*\}\}/g, projectName);
      resolvedText = resolvedText.replace(/\{\{\s*currency\s*\}\}/g, dealContext.currency || '');
      resolvedText = resolvedText.replace(/\{\{\s*contract_currency\s*\}\}/g, dealContext.currency || '');
    }

    // 6. Final check for remaining unresolved placeholders
    if (/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(resolvedText)) {
      throw new AppError('Сообщение содержит незаполненные переменные шаблона', 400);
    }

    const characterCount = resolvedText.length;
    const isUnicode = /[^\u0000-\u007F]/.test(resolvedText);
    const smsSegments = characterCount > 0
      ? (isUnicode ? (characterCount <= 70 ? 1 : Math.ceil(characterCount / 67)) : (characterCount <= 160 ? 1 : Math.ceil(characterCount / 153)))
      : 0;

    return {
      templateCode: code,
      text: resolvedText,
      characterCount,
      smsSegments,
      encoding: isUnicode ? 'UNICODE' : 'GSM-7',
      resolved: true
    };
  }

  /**
   * Preview template resolution (read-only, no DB insert, no Payom call).
   */
  async previewSms({ templateCode = null, text = null, clientId = null, dealId = null, paymentId = null, taskId = null, meetingId = null, language = null }) {
    const preview = await this.resolveTemplate({
      templateCode,
      text,
      clientId,
      dealId,
      paymentId,
      taskId: taskId || meetingId,
      language
    });
    const leadId = parseOptionalBigInt(clientId);
    const lead = leadId ? await LeadsRepository.findById(leadId) : null;
    return { ...preview, phone: lead?.phone || lead?.secondary_phone || null };
  }

  /**
   * Main method to send SMS safely with guaranteed audit trail and fail-closed rules.
   */
  async sendSms({
    clientId = null,
    phone = null,
    text = null,
    templateCode = null,
    dealId = null,
    contractId = null,
    paymentId = null,
    taskId = null,
    meetingId = null,
    userId = null,
    senderName = 'TOZON-PLAZA',
    existingMessageId = null,
    language = null
  }) {
    const normClientId = parseOptionalBigInt(clientId);
    const normDealId = parseOptionalBigInt(dealId);
    const normPaymentId = parseOptionalBigInt(paymentId);
    const normTaskId = parseOptionalBigInt(taskId || meetingId);
    // Persist the actual language selected for this dispatch; null means legacy caller.
    const smsLanguage = language ? normalizeSmsLanguage(language) : null;

    // Duplicate send protection for PAYMENT_RECEIVED
    if (templateCode === 'PAYMENT_RECEIVED' && normPaymentId) {
      try {
        const db = getDB();
        const { data: existingSms } = await db.from('sms_messages')
          .select('id, status')
          .eq('payment_id', normPaymentId)
          .in('status', ['sent', 'queued', 'sending', 'delivered'])
          .maybeSingle();

        if (existingSms) {
          throw new AppError('Подтверждение оплаты для данного платежа уже было отправлено', 400, 'SMS_DUPLICATE_PAYMENT_RECEIVED');
        }
      } catch (e) {
        if (e instanceof AppError) throw e;
      }
    }

    // 1. Resolve template text using unified server-side resolver
    let messageText = text;
    if (templateCode || (text && /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(text))) {
      const resolvedInfo = await this.resolveTemplate({
        templateCode,
        text,
        clientId: normClientId,
        dealId: normDealId,
        paymentId: normPaymentId,
        taskId: normTaskId,
        language
      });
      messageText = resolvedInfo.text;
    }

    let targetPhone = phone;
    let clientName = null;

    if (normClientId) {
      const lead = await LeadsRepository.findById(normClientId);
      if (lead) {
        clientName = lead.full_name;
        if (!targetPhone) {
          targetPhone = lead.phone || lead.secondary_phone;
        }
      } else if (!targetPhone) {
        throw new AppError(`Клиент с ID ${normClientId} не найден`, 404);
      }
    }

    if (normDealId) {
      const deal = await DealsRepository.getDealById(normDealId);
      if (!deal) {
        throw new AppError('Сделка не найдена', 404);
      }
      const dealLeadId = parseOptionalBigInt(deal.lead_id);
      if (normClientId && dealLeadId !== normClientId) {
        throw new AppError('Сделка не принадлежит указанному клиенту', 400);
      }
    }

    if (!targetPhone) {
      throw new AppError('Телефонный номер получателя не указан', 400);
    }

    const normResult = normalizePhoneNumber(targetPhone);
    if (!normResult.isValid) {
      throw new AppError(normResult.error || 'Некорректный телефонный номер', 400);
    }
    const normalizedPhone = normResult.normalized;
    if (!/^\+992\d{9}$/.test(normalizedPhone)) {
      throw new AppError('Payom поддерживает только номера Таджикистана. Используйте WhatsApp или Telegram.', 400, 'SMS_COUNTRY_UNSUPPORTED');
    }

    if (!messageText || typeof messageText !== 'string' || !messageText.trim()) {
      throw new AppError('Текст SMS сообщения не может быть пустым', 400);
    }
    const cleanedText = messageText.trim();

    if (/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(cleanedText)) {
      throw new AppError('Сообщение содержит незаполненные переменные шаблона', 400);
    }

    // Reuse pre-created outbox attempt record if existingMessageId provided
    let dbRecord = null;
    const cleanExistingId = parseOptionalBigInt(existingMessageId);
    if (cleanExistingId) {
      dbRecord = await SmsRepository.getById(cleanExistingId);
      if (!dbRecord) {
        throw new AppError('Предварительно созданная запись SMS не найдена. Отправка отменена', 500, 'SMS_ATTEMPT_NOT_FOUND');
      }
      if (dbRecord) {
        await SmsRepository.updateMessageStatus(dbRecord.id, {
          phone: normalizedPhone,
          message: cleanedText,
          language: smsLanguage,
          status: 'sending'
        });
      }
    }

    if (!dbRecord) {
      // Create initial queued record in DB FIRST (Audit Trail for non-outbox / standalone sends)
      dbRecord = await SmsRepository.createMessage({
        clientId: normClientId,
        dealId: normDealId,
        contractId,
        paymentId: normPaymentId,
        language: smsLanguage,
        phone: normalizedPhone,
        message: cleanedText,
        provider: 'PAYOM',
        senderName,
        status: 'queued',
        createdBy: userId
      });

      if (!dbRecord || !dbRecord.id) {
        throw new AppError('Не удалось зарегистрировать сообщение в базе данных (Audit Trail error)', 500);
      }

      await SmsRepository.updateMessageStatus(dbRecord.id, { status: 'sending' });
    }

    // 6. Call SMS Provider (Only reached if DB persistence succeeded)
    const providerResult = await this.provider.sendSms({
      phone: normalizedPhone,
      text: cleanedText,
      senderName
    });

    const now = new Date().toISOString();

    // 7. Process provider outcome & update DB record
    if (providerResult.success) {
      await SmsRepository.updateMessageStatus(dbRecord.id, {
        status: 'sent',
        providerMessageId: providerResult.providerMessageId,
        sentAt: now
      });

      const isMock = Boolean(providerResult.isMock);

      return {
        success: true,
        message: isMock ? 'SMS обработано в тестовом режиме (Mock)' : 'SMS успешно отправлено',
        data: {
          id: dbRecord.id,
          clientId,
          clientName,
          phone: normalizedPhone,
          message: cleanedText,
          senderName,
          status: 'sent',
          providerMessageId: providerResult.providerMessageId,
          isMock,
          sentAt: now
        }
      };
    } else {
      await SmsRepository.updateMessageStatus(dbRecord.id, {
        status: 'failed',
        errorCode: providerResult.errorCode,
        errorMessage: providerResult.errorMessage
      });

      NotificationsService.notifySmsFailed({
        id: dbRecord.id,
        recipient_phone: normalizedPhone,
        error_message: providerResult.errorMessage || providerResult.errorCode || 'Сбой доставки',
        created_at: now
      }).catch(err => {
        console.warn('Failed to dispatch SMS_FAILED notification:', err.message);
      });

      return {
        success: false,
        error: {
          code: providerResult.errorCode || 'SMS_SEND_FAILED',
          message: providerResult.errorMessage || 'Не удалось отправить SMS'
        },
        data: {
          id: dbRecord.id,
          phone: normalizedPhone,
          status: 'failed'
        }
      };
    }
  }

  /**
   * Fetch SMS dispatch history.
   */
  async getHistory(filters = {}, user = null) {
    return await SmsRepository.getHistory(filters, user);
  }

  /**
   * Fetch message templates.
   */
  async getTemplates() {
    return await SmsRepository.getTemplates();
  }
}

export const defaultSmsService = new SmsService();
