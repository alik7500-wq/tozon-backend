import express from 'express';
import { protect, restrictTo } from '../../middleware/auth.middleware.js';
import { SalesAutomationDetector } from './salesAutomationDetector.js';
import { isWithinSalesAutomationWindow, getBusinessDateTime } from '../../utils/businessTime.js';
import { getServiceDB, getDB } from '../../db/connection.js';
import {
  ALLOWED_RULE_EVENTS,
  ALLOWED_RULE_ACTIONS,
  ALLOWED_CONDITION_KEYS,
  ALLOWED_ACTION_PARAM_KEYS,
  validateCrmRulePayload,
  evaluateRuleConditions,
  checkRuleActionAvailability
} from './crmRuleEvaluator.js';

const getSafeDB = () => {
  try { return getServiceDB(); } catch { return getDB(); }
};

function getUserProjectScope(user) {
  const isAdminGlobalDefault =
    user?.role === 'ADMIN' &&
    user?.all_projects_access !== false &&
    !Array.isArray(user?.allowed_project_ids);
  const allProjects = user?.all_projects_access === true || isAdminGlobalDefault;
  const allowedProjectIds = new Set(
    Array.isArray(user?.allowed_project_ids) ? user.allowed_project_ids.map(Number) : []
  );
  return { allProjects, allowedProjectIds };
}

function canAccessRule(rule, scope) {
  if (scope.allProjects) return true;
  if (scope.allowedProjectIds.size === 0) return false;
  if (rule.project_id === null || rule.project_id === undefined) return false;
  return scope.allowedProjectIds.has(Number(rule.project_id));
}

const router = express.Router();

// Mock store / settings for local & cloud MVP
let automationSettings = {
  telegram: {
    enabled: true,
    botToken: '7182938491:AAHkL...SAMPLE_TOKEN',
    chatId: '-100293848123',
    status: 'CONNECTED',
    lastTestAt: new Date().toISOString()
  },
  whatsapp: {
    enabled: true,
    provider: 'Green-API / WABA',
    instanceId: '1101829384',
    apiToken: 'd8a9f0b1c2d3...TOKEN',
    status: 'ACTIVE',
    lastTestAt: new Date().toISOString()
  },
  sms: {
    enabled: true,
    provider: 'OsonSMS / Babilon-T',
    apiKey: 'oson_live_8912384912',
    senderId: 'TOZON',
    balance: '480 SMS',
    status: 'ACTIVE',
    lastTestAt: new Date().toISOString()
  }
};

let automationRules = [
  {
    id: 1,
    name: 'Мгновенное уведомление о новом лиде',
    eventType: 'LEAD_CREATED',
    channel: 'TELEGRAM',
    recipient: 'MANAGER_GROUP',
    delayMinutes: 0,
    isActive: true,
    template: '🔥 Новый лид в CRM!\nИмя: {{customerName}}\nТелефон: {{phone}}\nОбъект: {{projectName}}'
  },
  {
    id: 2,
    name: 'Напоминание о плановом платеже за 3 дня',
    eventType: 'PAYMENT_DUE_SOON',
    channel: 'WHATSAPP',
    recipient: 'CUSTOMER',
    delayMinutes: 0,
    isActive: true,
    template: 'Уважаемый(ая) {{customerName}}, напоминаем, что {{dueDate}} наступает срок очередного взноса {{amount}} по договору {{contractNumber}} (ЖК {{projectName}}).'
  },
  {
    id: 3,
    name: 'Электронный чек при поступлении оплаты',
    eventType: 'PAYMENT_RECEIVED',
    channel: 'SMS',
    recipient: 'CUSTOMER',
    delayMinutes: 0,
    isActive: true,
    template: 'TOZON CRM: По договору {{contractNumber}} принята оплата {{amount}}. Остаток долга: {{remainingDebt}}. Спасибо!'
  },
  {
    id: 4,
    name: 'Оповещение о просрочке платежа',
    eventType: 'PAYMENT_OVERDUE',
    channel: 'WHATSAPP',
    recipient: 'CUSTOMER',
    delayMinutes: 60,
    isActive: true,
    template: 'Здравствуйте, {{customerName}}! По договору {{contractNumber}} имеется просроченный взнос {{amount}}. Просим связаться с финансовым отделом Tozon.'
  },
  {
    id: 5,
    name: 'Истечение срока брони квартиры',
    eventType: 'RESERVATION_EXPIRING',
    channel: 'TELEGRAM',
    recipient: 'RESPONSIBLE_USER',
    delayMinutes: 0,
    isActive: true,
    template: '⚠️ Внимание! Истекает срок бронирования квартиры №{{unitNumber}} в ЖК {{projectName}} (Клиент: {{customerName}}).'
  }
];

let dispatchLogs = [
  {
    id: 1,
    channel: 'TELEGRAM',
    recipient: 'Отдел продаж (Группа Telegram)',
    event: 'LEAD_CREATED',
    message: '🔥 Новый лид в CRM! Имя: Алиев Рахим, Тел: +9929110106666, Объект: ЖК TOZON PLAZA',
    status: 'DELIVERED',
    sentAt: new Date(Date.now() - 15 * 60000).toISOString()
  },
  {
    id: 2,
    channel: 'SMS',
    recipient: '+992 92 777 9757',
    event: 'PAYMENT_RECEIVED',
    message: 'TOZON CRM: По договору 25601-2026-0004 принята оплата 10,000 USD. Спасибо!',
    status: 'DELIVERED',
    sentAt: new Date(Date.now() - 60 * 60000).toISOString()
  },
  {
    id: 3,
    channel: 'WHATSAPP',
    recipient: '+992 93 555 1234',
    event: 'PAYMENT_DUE_SOON',
    message: 'Уважаемый(ая) Шахноза Алиева, напоминаем о сроке платежа 1,500 USD по договору 25601-2026-0002.',
    status: 'DELIVERED',
    sentAt: new Date(Date.now() - 180 * 60000).toISOString()
  }
];

// GET /api/automation/settings
router.get('/settings', protect, (req, res) => {
  res.json({
    status: 'success',
    data: {
      settings: automationSettings,
      rules: automationRules,
      logs: dispatchLogs
    }
  });
});

// POST /api/automation/settings
router.post('/settings', protect, (req, res) => {
  if (req.body.settings) {
    automationSettings = { ...automationSettings, ...req.body.settings };
  }
  if (req.body.rules) {
    automationRules = req.body.rules;
  }
  res.json({
    status: 'success',
    data: {
      settings: automationSettings,
      rules: automationRules
    }
  });
});

// POST /api/automation/test-send
router.post('/test-send', protect, (req, res) => {
  const { channel, recipient, message } = req.body;
  
  const newLog = {
    id: Date.now(),
    channel: channel || 'TELEGRAM',
    recipient: recipient || 'Тестовый получатель',
    event: 'MANUAL_TEST',
    message: message || 'Тестовое уведомление из Tozon CRM',
    status: 'DELIVERED',
    sentAt: new Date().toISOString()
  };

  dispatchLogs.unshift(newLog);

  res.json({
    status: 'success',
    message: `Тестовое сообщение успешно отправлено через ${channel}!`,
    data: { log: newLog }
  });
});

// PATCH /api/automation/rules/:id/toggle
router.patch('/rules/:id/toggle', protect, (req, res) => {
  const ruleId = parseInt(req.params.id, 10);
  const rule = automationRules.find(r => r.id === ruleId);
  if (rule) {
    rule.isActive = !rule.isActive;
    return res.json({ status: 'success', data: { rule } });
  }
  res.status(404).json({ status: 'error', message: 'Правило не найдено' });
});

// POST /api/automation/run-detector
router.post('/run-detector', async (req, res) => {
  try {
    const cronSecret = process.env.SALES_AUTOMATION_CRON_SECRET || 'TOZON_SALES_AUTOMATION_SECRET_2026';
    const providedSecret = req.headers['x-cron-secret'] || (req.headers.authorization ? req.headers.authorization.replace('Bearer ', '').trim() : null);

    if (!providedSecret || providedSecret !== cronSecret) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED_CRON_SECRET',
          message: 'Доступ запрещен: требуется действительный секрет авторизации служб Cron.'
        }
      });
    }

    const isDryRun = req.query.dryRun === 'true' || req.body?.isDryRun === true || req.body?.dryRun === true;
    const isFeatureEnabled = process.env.SALES_AUTOMATION_ENABLED !== undefined ? process.env.SALES_AUTOMATION_ENABLED === 'true' : true;

    if (!isFeatureEnabled && !isDryRun) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SALES_AUTOMATION_DISABLED',
          message: 'Модуль Sales Automation отключен флагом SALES_AUTOMATION_ENABLED=false. Живое создание уведомлений заблокировано.'
        }
      });
    }

    const businessDate = req.query.businessDate || req.body?.businessDate || null;
    const effectiveDryRun = isDryRun || !isFeatureEnabled;

    // Safe Working Hours Window Enforcement (08:00 - 20:00 Asia/Dushanbe inclusive)
    // Allows 20:00 run (up to 20:05 for container startup), but strictly excludes 20:30 (15:30 UTC) or nighttime.
    const enforceWindow = req.query.enforceWindow !== 'false' && req.body?.enforceWindow !== false && !isDryRun;
    if (enforceWindow && !isWithinSalesAutomationWindow()) {
      const bdt = getBusinessDateTime();
      return res.json({
        success: true,
        skipped: true,
        reason: 'OUTSIDE_WORKING_HOURS',
        message: `Вызов пропущен: текущее время (${bdt.timeStr} Asia/Dushanbe) находится вне рабочего окна 08:00–20:00 включительно.`,
        dushanbeTime: bdt.timeStr
      });
    }

    const stats = await SalesAutomationDetector.runDetectionCycle({
      businessDate,
      isDryRun: effectiveDryRun
    });

    return res.json({
      success: true,
      data: {
        featureEnabled: isFeatureEnabled,
        effectiveDryRun,
        stats
      }
    });
  } catch (err) {
    console.error('[AutomationRouter] Error running sales automation detector:', err);
    return res.status(500).json({
      success: false,
      error: {
        code: 'DETECTOR_EXECUTION_ERROR',
        message: err.message || 'Ошибка выполнения детектора Sales Automation'
      }
    });
  }
});

// F-19: Controlled CRM Automation Rules (save separated from activation, preview without side effects)
router.get('/crm-rules', protect, restrictTo('ADMIN', 'DIRECTOR'), async (req, res, next) => {
  try {
    const scope = getUserProjectScope(req.user);
    if (!scope.allProjects && scope.allowedProjectIds.size === 0) {
      return res.json({
        status: 'success',
        data: {
          rules: [],
          executions: [],
          allowedEvents: ALLOWED_RULE_EVENTS,
          allowedActions: ALLOWED_RULE_ACTIONS,
          allowedConditionKeys: ALLOWED_CONDITION_KEYS,
          allowedActionParams: ALLOWED_ACTION_PARAM_KEYS
        }
      });
    }

    const db = getSafeDB();
    const { data: rawRules, error: rulesErr } = await db
      .from('crm_automation_rules')
      .select('*')
      .order('id', { ascending: false });
    if (rulesErr) throw rulesErr;

    const rules = (rawRules || []).filter((r) => canAccessRule(r, scope));
    const allowedRuleIds = new Set(rules.map((r) => Number(r.id)));

    const { data: rawExecutions, error: execErr } = await db
      .from('crm_automation_executions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (execErr) throw execErr;

    const executions = (rawExecutions || []).filter((ex) => allowedRuleIds.has(Number(ex.rule_id)));

    res.json({
      status: 'success',
      data: {
        rules,
        executions,
        allowedEvents: ALLOWED_RULE_EVENTS,
        allowedActions: ALLOWED_RULE_ACTIONS,
        allowedConditionKeys: ALLOWED_CONDITION_KEYS,
        allowedActionParams: ALLOWED_ACTION_PARAM_KEYS
      }
    });
  } catch (err) { next(err); }
});

router.post('/crm-rules', protect, restrictTo('ADMIN', 'DIRECTOR'), async (req, res, next) => {
  try {
    const validation = validateCrmRulePayload(req.body || {});
    if (!validation.valid) {
      return res.status(400).json({
        status: 'error',
        code: 'VALIDATION_ERROR',
        message: validation.errors.join('; ')
      });
    }

    const scope = getUserProjectScope(req.user);
    if (!canAccessRule(validation.value, scope)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN',
        message: 'Недостаточно проектных прав для создания правила в этом проекте'
      });
    }

    const db = getSafeDB();
    const { data, error } = await db
      .from('crm_automation_rules')
      .insert([{
        ...validation.value,
        is_enabled: false, // Always saved disabled; activation requires explicit toggle (F-19)
        version: 1,
        created_by: req.user.id,
        updated_by: req.user.id
      }])
      .select()
      .single();
    if (error) throw error;
    res.status(201).json({ status: 'success', data: { rule: data } });
  } catch (err) { next(err); }
});

router.put('/crm-rules/:id', protect, restrictTo('ADMIN', 'DIRECTOR'), async (req, res, next) => {
  try {
    const expectedVersion = Number(req.body?.expected_version);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return res.status(400).json({
        status: 'error',
        code: 'VERSION_REQUIRED',
        message: 'Требуется корректный expected_version для обновления правила'
      });
    }

    const validation = validateCrmRulePayload(req.body || {});
    if (!validation.valid) {
      return res.status(400).json({
        status: 'error',
        code: 'VALIDATION_ERROR',
        message: validation.errors.join('; ')
      });
    }

    const db = getSafeDB();
    const { data: existing, error: fetchErr } = await db
      .from('crm_automation_rules')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ status: 'error', message: 'Правило не найдено' });

    const scope = getUserProjectScope(req.user);
    if (!canAccessRule(existing, scope) || !canAccessRule(validation.value, scope)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN',
        message: 'Недостаточно проектных прав для изменения этого правила'
      });
    }

    if (Number(existing.version) !== expectedVersion) {
      return res.status(409).json({
        status: 'error',
        code: 'VERSION_CONFLICT',
        message: 'Правило было изменено другим пользователем; обновите список'
      });
    }

    // Editing a rule resets is_enabled to false and bumps version (explicit re-activation policy!)
    const { data: updated, error: updErr } = await db
      .from('crm_automation_rules')
      .update({
        ...validation.value,
        is_enabled: false,
        version: expectedVersion + 1,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      })
      .eq('id', existing.id)
      .eq('version', expectedVersion)
      .select()
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return res.status(409).json({
        status: 'error',
        code: 'VERSION_CONFLICT',
        message: 'Конкурентное изменение правила; повторите после обновления'
      });
    }

    res.json({
      status: 'success',
      data: {
        rule: updated,
        requiresReEnable: Boolean(existing.is_enabled)
      }
    });
  } catch (err) { next(err); }
});

router.post('/crm-rules/:id/preview', protect, restrictTo('ADMIN', 'DIRECTOR'), async (req, res, next) => {
  try {
    const db = getSafeDB();
    const { data: rule, error: ruleErr } = await db
      .from('crm_automation_rules')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();
    if (ruleErr) throw ruleErr;
    if (!rule) return res.status(404).json({ status: 'error', message: 'Правило не найдено' });

    const scope = getUserProjectScope(req.user);
    if (!canAccessRule(rule, scope)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN',
        message: 'Недостаточно проектных прав для предпросмотра этого правила'
      });
    }

    let query = db
      .from('leads')
      .select('id, full_name, stage, status, source, source_code, budget_max_minor, interested_project_id, responsible_user_id')
      .is('archived_at', null)
      .limit(200);
    if (rule.project_id) {
      query = query.eq('interested_project_id', rule.project_id);
    } else if (!scope.allProjects) {
      query = query.in('interested_project_id', [...scope.allowedProjectIds]);
    }
    const { data: leads, error: leadsErr } = await query;
    if (leadsErr) throw leadsErr;

    const simulatedEvent = {
      event_type: rule.event_type,
      payload_json: (req.body && typeof req.body.simulatedEvent === 'object' && req.body.simulatedEvent) || {}
    };

    const matchedLeadIds = [];
    const skipReasons = {};
    const missingEventFields = new Set();

    for (const lead of (leads || [])) {
      const condRes = evaluateRuleConditions(rule, simulatedEvent, lead, { isPreview: true });
      if (!condRes.matched) {
        skipReasons[condRes.reason] = (skipReasons[condRes.reason] || 0) + 1;
        if (condRes.missingField) missingEventFields.add(condRes.missingField);
        continue;
      }
      const actionRes = checkRuleActionAvailability(rule, lead);
      if (!actionRes.available) {
        skipReasons[actionRes.reason] = (skipReasons[actionRes.reason] || 0) + 1;
        continue;
      }
      matchedLeadIds.push(lead.id);
    }

    // Preview has zero side effects (A47): never creates tasks, notifications, outbox, or execution rows
    res.json({
      status: 'success',
      data: {
        ruleId: rule.id,
        version: rule.version,
        dryRun: true,
        sideEffects: 'NONE',
        previewScope: 'CURRENT_LEADS_AND_SIMULATED_EVENT',
        totalEvaluated: (leads || []).length,
        estimatedAffectedCount: matchedLeadIds.length,
        wouldSkipCount: (leads || []).length - matchedLeadIds.length,
        skipReasons,
        missingEventFields: [...missingEventFields],
        sampleLeadIds: matchedLeadIds.slice(0, 10)
      }
    });
  } catch (err) { next(err); }
});

router.patch('/crm-rules/:id/toggle', protect, restrictTo('ADMIN', 'DIRECTOR'), async (req, res, next) => {
  try {
    const db = getSafeDB();
    const { data: existing, error: fetchErr } = await db
      .from('crm_automation_rules')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ status: 'error', message: 'Правило не найдено' });

    const scope = getUserProjectScope(req.user);
    if (!canAccessRule(existing, scope)) {
      return res.status(403).json({
        status: 'error',
        code: 'FORBIDDEN',
        message: 'Недостаточно проектных прав для управления этим правилом'
      });
    }

    const expectedVersion = req.body?.expected_version !== undefined
      ? Number(req.body.expected_version)
      : Number(existing.version || 1);
    if (!Number.isInteger(expectedVersion) || expectedVersion !== Number(existing.version || 1)) {
      return res.status(409).json({
        status: 'error',
        code: 'VERSION_CONFLICT',
        message: 'Правило было изменено; обновите данные перед переключением'
      });
    }

    const nextEnabled = typeof req.body?.is_enabled === 'boolean' ? req.body.is_enabled : !existing.is_enabled;
    if (nextEnabled) {
      const check = validateCrmRulePayload(existing);
      if (!check.valid) {
        return res.status(400).json({
          status: 'error',
          code: 'VALIDATION_ERROR',
          message: `Нельзя включить некорректное правило: ${check.errors.join('; ')}`
        });
      }
    }

    const { data: updated, error: updErr } = await db
      .from('crm_automation_rules')
      .update({
        is_enabled: nextEnabled,
        version: expectedVersion + 1,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      })
      .eq('id', existing.id)
      .eq('version', expectedVersion)
      .select()
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return res.status(409).json({
        status: 'error',
        code: 'VERSION_CONFLICT',
        message: 'Конкурентное изменение правила'
      });
    }

    res.json({ status: 'success', data: { rule: updated } });
  } catch (err) { next(err); }
});

export { router as automationRouter };
