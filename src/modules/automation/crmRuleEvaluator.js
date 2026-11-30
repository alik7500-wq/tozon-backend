/**
 * Shared Whitelist, Validation & Deterministic Evaluator for CRM Automation Rules (F-19, A47).
 * Single source of truth shared by /api/automation/crm-rules (validation & dry-run preview)
 * and OutboxWorkerService (actual execution).
 */

export const ALLOWED_RULE_EVENTS = Object.freeze([
  'LEAD_CREATED',
  'LEAD_IMPORTED',
  'LEAD_ASSIGNED',
  'LEAD_STAGE_CHANGED',
  'LEAD_LOST',
  'COMMUNICATION_LOGGED'
]);

export const ALLOWED_RULE_ACTIONS = Object.freeze([
  'CREATE_TASK',
  'IN_APP_NOTIFICATION'
]);

export const ALLOWED_CONDITION_KEYS = Object.freeze([
  'stage',
  'min_budget_minor',
  'channel',
  'outcome',
  'comm_event_type'
]);

export const ALLOWED_ACTION_PARAM_KEYS = Object.freeze({
  CREATE_TASK: ['sla_minutes', 'due_at', 'task_type', 'priority', 'title', 'description'],
  IN_APP_NOTIFICATION: ['title', 'message']
});

const ALLOWED_TASK_TYPES = new Set(['CALL', 'MEETING', 'SHOWING', 'FOLLOW_UP', 'OTHER']);
const ALLOWED_TASK_PRIORITIES = new Set(['LOW', 'NORMAL', 'HIGH']);

function assertPlainObject(val, fieldName) {
  if (val === undefined || val === null) return {};
  if (typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`Поле ${fieldName} должно быть объектом`);
  }
  return val;
}

/**
 * Strictly validates rule payload against whitelisted events, actions, condition keys,
 * and action parameter keys (no arbitrary code, SQL, or URLs).
 */
export function validateCrmRulePayload(input = {}) {
  const errors = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 160) {
    errors.push('Укажите корректное название правила (1–160 символов)');
  }

  const eventType = String(input.event_type || '').trim();
  if (!ALLOWED_RULE_EVENTS.includes(eventType)) {
    errors.push(`Неподдерживаемое событие: ${eventType || 'пусто'}`);
  }

  const actionType = String(input.action_type || '').trim();
  if (!ALLOWED_RULE_ACTIONS.includes(actionType)) {
    errors.push(`Неподдерживаемое действие: ${actionType || 'пусто'}`);
  }

  let projectId = null;
  if (input.project_id !== undefined && input.project_id !== null && input.project_id !== '') {
    const parsed = Number(input.project_id);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      errors.push('Некорректный project_id');
    } else {
      projectId = parsed;
    }
  }

  let sourceCode = null;
  if (input.source_code !== undefined && input.source_code !== null && String(input.source_code).trim() !== '') {
    sourceCode = String(input.source_code).trim().toUpperCase();
    if (!/^[A-Z0-9_]{2,64}$/.test(sourceCode)) {
      errors.push('Некорректный source_code');
    }
  }

  let conditions = {};
  try {
    conditions = assertPlainObject(input.conditions_json, 'conditions_json');
    for (const key of Object.keys(conditions)) {
      if (!ALLOWED_CONDITION_KEYS.includes(key)) {
        errors.push(`Неподдерживаемое условие: ${key}`);
      }
    }
    if (conditions.min_budget_minor !== undefined && conditions.min_budget_minor !== null && conditions.min_budget_minor !== '') {
      const budget = Number(conditions.min_budget_minor);
      if (!Number.isFinite(budget) || budget < 0) {
        errors.push('min_budget_minor должен быть неотрицательным числом');
      }
    }
  } catch (e) {
    errors.push(e.message);
  }

  let actionParams = {};
  try {
    actionParams = assertPlainObject(input.action_params_json, 'action_params_json');
    const allowedParams = ALLOWED_ACTION_PARAM_KEYS[actionType] || [];
    for (const key of Object.keys(actionParams)) {
      if (!allowedParams.includes(key)) {
        errors.push(`Неподдерживаемый параметр действия ${actionType}: ${key}`);
      }
    }
    if (actionType === 'CREATE_TASK') {
      if (actionParams.sla_minutes !== undefined && actionParams.sla_minutes !== '') {
        const mins = Number(actionParams.sla_minutes);
        if (!Number.isFinite(mins) || mins < 1 || mins > 43200) {
          errors.push('sla_minutes должен быть в диапазоне 1–43200');
        }
      }
      if (actionParams.task_type && !ALLOWED_TASK_TYPES.has(String(actionParams.task_type).toUpperCase())) {
        errors.push(`Неподдерживаемый task_type: ${actionParams.task_type}`);
      }
      if (actionParams.priority && !ALLOWED_TASK_PRIORITIES.has(String(actionParams.priority).toUpperCase())) {
        errors.push(`Неподдерживаемый priority: ${actionParams.priority}`);
      }
    }
  } catch (e) {
    errors.push(e.message);
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const cleanConditions = {};
  for (const key of ALLOWED_CONDITION_KEYS) {
    const val = conditions[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      cleanConditions[key] = key === 'min_budget_minor' ? Number(val) : String(val).trim().toUpperCase();
    }
  }

  const cleanActionParams = {};
  for (const key of ALLOWED_ACTION_PARAM_KEYS[actionType] || []) {
    const val = actionParams[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      cleanActionParams[key] = key === 'sla_minutes' ? Number(val) : String(val).trim();
    }
  }

  return {
    valid: true,
    value: {
      name,
      project_id: projectId,
      source_code: sourceCode,
      event_type: eventType,
      conditions_json: cleanConditions,
      action_type: actionType,
      action_params_json: cleanActionParams
    }
  };
}

/**
 * Shared condition evaluator used by BOTH OutboxWorkerService and /crm-rules/:id/preview.
 * Never guesses missing event payload fields.
 */
export function evaluateRuleConditions(rule, event = {}, lead = {}, { isPreview = false } = {}) {
  if (rule.project_id && Number(rule.project_id) !== Number(lead.interested_project_id)) {
    return { matched: false, reason: 'PROJECT_MISMATCH' };
  }

  const leadSource = String(lead.source_code || lead.source || '').toUpperCase();
  if (rule.source_code && String(rule.source_code).toUpperCase() !== leadSource) {
    return { matched: false, reason: 'SOURCE_MISMATCH' };
  }

  const cond = rule.conditions_json || {};
  const currentStage = String(lead.stage || lead.status || 'NEW').toUpperCase();
  if (cond.stage && String(cond.stage).toUpperCase() !== currentStage) {
    return { matched: false, reason: 'STAGE_MISMATCH' };
  }

  if (cond.min_budget_minor !== undefined && Number(lead.budget_max_minor || 0) < Number(cond.min_budget_minor)) {
    return { matched: false, reason: 'BUDGET_BELOW_MIN' };
  }

  const payload = event?.payload_json || {};
  if (cond.channel) {
    if (!payload.channel) {
      return { matched: false, reason: isPreview ? 'MISSING_EVENT_CONTEXT' : 'CHANNEL_MISMATCH', missingField: 'channel' };
    }
    if (String(cond.channel).toUpperCase() !== String(payload.channel).toUpperCase()) {
      return { matched: false, reason: 'CHANNEL_MISMATCH' };
    }
  }

  if (cond.outcome) {
    if (!payload.outcome) {
      return { matched: false, reason: isPreview ? 'MISSING_EVENT_CONTEXT' : 'OUTCOME_MISMATCH', missingField: 'outcome' };
    }
    if (String(cond.outcome).toUpperCase() !== String(payload.outcome).toUpperCase()) {
      return { matched: false, reason: 'OUTCOME_MISMATCH' };
    }
  }

  if (cond.comm_event_type) {
    if (!payload.comm_event_type) {
      return { matched: false, reason: isPreview ? 'MISSING_EVENT_CONTEXT' : 'COMM_EVENT_TYPE_MISMATCH', missingField: 'comm_event_type' };
    }
    if (String(cond.comm_event_type).toUpperCase() !== String(payload.comm_event_type).toUpperCase()) {
      return { matched: false, reason: 'COMM_EVENT_TYPE_MISMATCH' };
    }
  }

  return { matched: true, reason: 'MATCHED' };
}

/**
 * Checks whether the rule's action can actually produce an effect for this lead.
 */
export function checkRuleActionAvailability(rule, lead = {}) {
  if (!ALLOWED_RULE_ACTIONS.includes(rule.action_type)) {
    return { available: false, reason: 'UNSUPPORTED_RULE_ACTION' };
  }
  if (!lead.responsible_user_id) {
    return { available: false, reason: 'NO_RESPONSIBLE_USER' };
  }
  return { available: true, reason: 'READY' };
}
