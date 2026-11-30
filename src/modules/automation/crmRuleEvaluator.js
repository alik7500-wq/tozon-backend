/**
 * Shared Whitelist, Validation & Deterministic Evaluator for CRM Automation Rules (F-19, A47).
 * Single source of truth shared by /api/automation/crm-rules (validation & dry-run preview)
 * and OutboxWorkerService (actual execution).
 */
import { CANONICAL_STAGE_CODES, COMMUNICATION_EVENT_TYPES } from '../leads/leadDomain.js';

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

export const ALLOWED_TOP_LEVEL_RULE_KEYS = new Set([
  'name',
  'project_id',
  'source_code',
  'event_type',
  'conditions_json',
  'action_type',
  'action_params_json',
  'expected_version'
]);

const ALLOWED_STAGES = new Set(CANONICAL_STAGE_CODES);
const ALLOWED_COMM_EVENT_TYPES = new Set(Object.values(COMMUNICATION_EVENT_TYPES));
const ALLOWED_CHANNELS = new Set([
  'CALL', 'PHONE', 'INSTAGRAM', 'SMS', 'MEETING', 'SHOWING', 'NOTE',
  'WHATSAPP', 'TELEGRAM', 'FACEBOOK', 'WEBSITE', 'WALK_IN', 'REFERRAL', 'EMAIL'
]);
const ALLOWED_OUTCOMES = new Set([
  'CONNECTED', 'NO_ANSWER', 'BUSY', 'INTERESTED', 'NOT_INTERESTED',
  'CALLBACK_REQUESTED', 'MEETING_AGREED', 'SHOWING_AGREED', 'COMPLETED',
  'NO_SHOW', 'CANCELLED', 'REJECTED', 'WON', 'LOST', 'OTHER'
]);
const COMMUNICATION_ONLY_CONDITIONS = new Set(['channel', 'outcome', 'comm_event_type']);

const ALLOWED_TASK_TYPES = new Set(['CALL', 'MEETING', 'SHOWING', 'FOLLOW_UP', 'OTHER']);
const ALLOWED_TASK_PRIORITIES = new Set(['LOW', 'NORMAL', 'HIGH']);
const ISO_TZ_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

function parseStrictInt(val) {
  if (typeof val === 'boolean' || typeof val === 'object') return NaN;
  if (typeof val === 'string' && val.trim() === '') return NaN;
  const n = Number(val);
  return Number.isInteger(n) ? n : NaN;
}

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
export function validateCrmRulePayload(input = {}, { allowExtraTopLevelKeys = false } = {}) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['Тело запроса должно быть объектом'] };
  }

  if (!allowExtraTopLevelKeys) {
    for (const key of Object.keys(input)) {
      if (!ALLOWED_TOP_LEVEL_RULE_KEYS.has(key)) {
        errors.push(`Неизвестное поле верхнего уровня: ${key}`);
      }
    }
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 160) {
    errors.push('Укажите корректное название правила (1–160 символов)');
  }

  const eventType = String(input.event_type || '').trim().toUpperCase();
  if (!ALLOWED_RULE_EVENTS.includes(eventType)) {
    errors.push(`Неподдерживаемое событие: ${eventType || 'пусто'}`);
  }

  const actionType = String(input.action_type || '').trim().toUpperCase();
  if (!ALLOWED_RULE_ACTIONS.includes(actionType)) {
    errors.push(`Неподдерживаемое действие: ${actionType || 'пусто'}`);
  }

  let projectId = null;
  if (input.project_id !== undefined && input.project_id !== null && input.project_id !== '') {
    const parsed = parseStrictInt(input.project_id);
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
      } else if (COMMUNICATION_ONLY_CONDITIONS.has(key) && conditions[key] !== undefined && conditions[key] !== null && String(conditions[key]).trim() !== '' && eventType && eventType !== 'COMMUNICATION_LOGGED') {
        errors.push(`Условие ${key} допустимо только для события COMMUNICATION_LOGGED`);
      }
    }
    if (conditions.stage !== undefined && conditions.stage !== null && String(conditions.stage).trim() !== '') {
      const stageVal = String(conditions.stage).trim().toUpperCase();
      if (!ALLOWED_STAGES.has(stageVal)) {
        errors.push(`Недопустимое значение stage: ${conditions.stage}`);
      }
    }
    if (conditions.channel !== undefined && conditions.channel !== null && String(conditions.channel).trim() !== '') {
      const chVal = String(conditions.channel).trim().toUpperCase();
      if (!ALLOWED_CHANNELS.has(chVal)) {
        errors.push(`Недопустимое значение channel: ${conditions.channel}`);
      }
    }
    if (conditions.outcome !== undefined && conditions.outcome !== null && String(conditions.outcome).trim() !== '') {
      const outVal = String(conditions.outcome).trim().toUpperCase();
      if (!ALLOWED_OUTCOMES.has(outVal)) {
        errors.push(`Недопустимое значение outcome: ${conditions.outcome}`);
      }
    }
    if (conditions.comm_event_type !== undefined && conditions.comm_event_type !== null && String(conditions.comm_event_type).trim() !== '') {
      const commVal = String(conditions.comm_event_type).trim().toUpperCase();
      if (!ALLOWED_COMM_EVENT_TYPES.has(commVal)) {
        errors.push(`Недопустимое значение comm_event_type: ${conditions.comm_event_type}`);
      }
    }
    if (conditions.min_budget_minor !== undefined && conditions.min_budget_minor !== null && conditions.min_budget_minor !== '') {
      const budget = parseStrictInt(conditions.min_budget_minor);
      if (!Number.isInteger(budget) || budget < 0) {
        errors.push('min_budget_minor должен быть неотрицательным целым числом');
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
      if (actionParams.sla_minutes !== undefined && actionParams.sla_minutes !== null && actionParams.sla_minutes !== '') {
        const mins = parseStrictInt(actionParams.sla_minutes);
        if (!Number.isInteger(mins) || mins < 1 || mins > 43200) {
          errors.push('sla_minutes должен быть целым числом в диапазоне 1–43200');
        }
      }
      if (actionParams.due_at !== undefined && actionParams.due_at !== null && String(actionParams.due_at).trim() !== '') {
        const dueStr = String(actionParams.due_at).trim();
        if (!ISO_TZ_REGEX.test(dueStr) || !Number.isFinite(Date.parse(dueStr))) {
          errors.push('due_at должен быть корректной датой ISO-8601 с явным часовым поясом (например Z или +05:00)');
        }
      }
      if (actionParams.task_type !== undefined && actionParams.task_type !== null && String(actionParams.task_type).trim() !== '' && !ALLOWED_TASK_TYPES.has(String(actionParams.task_type).trim().toUpperCase())) {
        errors.push(`Неподдерживаемый task_type: ${actionParams.task_type}`);
      }
      if (actionParams.priority !== undefined && actionParams.priority !== null && String(actionParams.priority).trim() !== '' && !ALLOWED_TASK_PRIORITIES.has(String(actionParams.priority).trim().toUpperCase())) {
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
      cleanConditions[key] = key === 'min_budget_minor' ? parseStrictInt(val) : String(val).trim().toUpperCase();
    }
  }

  const cleanActionParams = {};
  for (const key of ALLOWED_ACTION_PARAM_KEYS[actionType] || []) {
    const val = actionParams[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      if (key === 'sla_minutes') {
        cleanActionParams[key] = parseStrictInt(val);
      } else if (key === 'due_at') {
        cleanActionParams[key] = new Date(String(val).trim()).toISOString();
      } else if (key === 'task_type' || key === 'priority') {
        cleanActionParams[key] = String(val).trim().toUpperCase();
      } else {
        cleanActionParams[key] = String(val).trim();
      }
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
 * Shared by both /crm-rules/:id/preview and OutboxWorkerService (mirrored by fn_apply_outbox_effect).
 */
export function checkRuleActionAvailability(
  rule,
  lead = {},
  { responsibleUser = undefined, hasProjectAccess = undefined, hasSignedDeal = false, requireOpen = undefined } = {}
) {
  if (!ALLOWED_RULE_ACTIONS.includes(rule.action_type)) {
    return { available: false, reason: 'UNSUPPORTED_RULE_ACTION' };
  }
  if (!lead || lead.archived_at) {
    return { available: false, reason: 'LEAD_ARCHIVED_OR_MISSING' };
  }
  const mustBeOpen = requireOpen !== undefined ? requireOpen : rule.event_type !== 'LEAD_LOST';
  if (
    mustBeOpen &&
    (hasSignedDeal || ['SIGNED', 'LOST'].includes(String(lead.stage || '').toUpperCase()) || ['WON', 'LOST'].includes(String(lead.status || '').toUpperCase()))
  ) {
    return { available: false, reason: 'LEAD_CLOSED_OR_SIGNED' };
  }
  if (!lead.responsible_user_id) {
    return { available: false, reason: 'NO_RESPONSIBLE_USER' };
  }
  if (responsibleUser !== undefined) {
    if (!responsibleUser || Number(responsibleUser.is_active ?? 0) !== 1) {
      return { available: false, reason: 'USER_INACTIVE' };
    }
    if (!responsibleUser.all_projects_access) {
      if (!lead.interested_project_id || !hasProjectAccess) {
        return { available: false, reason: 'PROJECT_ACCESS_DENIED' };
      }
    }
  }
  return { available: true, reason: 'READY' };
}
