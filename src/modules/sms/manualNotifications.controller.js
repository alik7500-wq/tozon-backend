import { getServiceDB } from '../../db/connection.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { parseRequiredBigInt } from '../../utils/idNormalizer.js';
import { normalizePhoneNumber } from '../../utils/phoneNormalizer.js';

const table = 'manual_notification_history';
const fields = 'id,operation_id,client_id,project_id,deal_id,created_by,channel,language,phone,message,status,parent_id,sms_event_id,created_at';
const requestStatus = 'LINK_REQUESTED';
const confirmedStatus = 'MANUALLY_CONFIRMED';

export function canAccessManualProject(user, projectId) {
  if (!user) return false;
  if (!projectId) return user.role === 'ADMIN';
  if (Array.isArray(user.assigned_project_ids)) {
    return user.assigned_project_ids.some(id => String(id) === String(projectId));
  }
  return ['ADMIN', 'DIRECTOR'].includes(user.role) ||
    user.permissions?.includes(`sms.project.${projectId}`) === true;
}

async function read(query) {
  const { data, error } = await query;
  if (error) throw new AppError('Журнал уведомлений временно недоступен', 503);
  return data;
}

function requireProject(user, projectId) {
  if (!canAccessManualProject(user, projectId)) {
    throw new AppError('Доступ к уведомлениям этого ЖК запрещён', 403);
  }
}

async function save(db, row) {
  const { data, error } = await db.from(table).insert(row).select(fields).single();
  if (!error) return data;
  if (error.code === '55000') throw new AppError('SMS уже обрабатывается. Повторите подтверждение после обработки SMS.', 409);
  if (error.code === '23514') throw new AppError('Уведомление не соответствует событию или исходной записи', 400);
  if (error.code !== '23505') throw new AppError('Не удалось сохранить уведомление', 503);

  const byOperation = await read(db.from(table).select(fields).eq('operation_id', row.operation_id).maybeSingle());
  if (byOperation) {
    const matches = Object.entries(row).every(([key, value]) => String(byOperation[key]) === String(value));
    if (matches) return byOperation;
    throw new AppError('Идентификатор операции уже используется', 409);
  }

  if (row.parent_id) {
    const confirmation = await read(db.from(table).select(fields).eq('parent_id', row.parent_id).maybeSingle());
    if (confirmation && String(confirmation.created_by) === String(row.created_by)) return confirmation;
  }
  throw new AppError('Операция уже зарегистрирована', 409);
}

function endpoint(handler) {
  return async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, data: await handler(getServiceDB(), req) });
    } catch (error) {
      next(error);
    }
  };
}

function operationId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
    throw new AppError('Укажите идентификатор операции', 400);
  }
  return value.toLowerCase();
}

export const listManualNotifications = endpoint(async (db, req) => {
  const clientId = parseRequiredBigInt(req.query.clientId, 'clientId');
  let query = db.from(table).select(fields).eq('client_id', clientId);
  const global = ['ADMIN', 'DIRECTOR'].includes(req.user.role) && !Array.isArray(req.user.assigned_project_ids);
  if (!global) {
    const projects = req.user.assigned_project_ids ?? (req.user.permissions || [])
      .map(permission => /^sms\.project\.(\d+)$/.exec(permission)?.[1]).filter(Boolean);
    if (!projects.length) return [];
    query = query.in('project_id', projects);
  } else if (req.user.role !== 'ADMIN') {
    query = query.not('project_id', 'is', null);
  }
  // Page by original messages, not raw journal events. Otherwise a late
  // confirmation can displace its original message from the 100-row window.
  const originals = await read(query.eq('status', requestStatus)
    .order('id', { ascending: false }).limit(100));
  if (!originals.length) return [];

  const originalIds = originals.map(row => row.id);
  // Each original can have at most one confirmation (unique parent_id).
  // Fetch confirmations by parent ID; never page them independently.
  const confirmed = await read(db.from(table).select(fields)
    .in('parent_id', originalIds).eq('status', confirmedStatus));
  const allowedOriginals = new Map(originals.map(row => [String(row.id), row]));
  const matchingConfirmations = confirmed.filter(row => {
    const parent = allowedOriginals.get(String(row.parent_id));
    return parent && String(parent.client_id) === String(row.client_id) &&
      String(parent.project_id) === String(row.project_id) &&
      String(parent.created_by) === String(row.created_by);
  });
  return [...originals, ...matchingConfirmations].sort((a, b) => Number(b.id) - Number(a.id));
});

export const registerManualNotification = endpoint(async (db, req) => {
  const { clientId, dealId, smsEventId, channel, language = 'tj', phone, message } = req.body || {};
  const id = operationId(req.body?.operationId);
  const client = await read(db.from('leads').select('id,phone,secondary_phone,interested_project_id')
    .eq('id', parseRequiredBigInt(clientId, 'clientId')).maybeSingle());
  if (!client) throw new AppError('Клиент не найден', 404);

  let projectId = client.interested_project_id;
  let deal = null;
  if (dealId != null) {
    deal = await read(db.from('deals').select('id,lead_id,units(floors(sections(buildings(project_id))))')
      .eq('id', parseRequiredBigInt(dealId, 'dealId')).maybeSingle());
    if (!deal || String(deal.lead_id) !== String(client.id)) throw new AppError('Договор клиента не найден', 404);
    projectId = deal.units?.floors?.sections?.buildings?.project_id;
    if (!projectId) throw new AppError('У договора отсутствует ЖК', 409);
  }
  requireProject(req.user, projectId);

  const normalized = normalizePhoneNumber(phone);
  const registered = [client.phone, client.secondary_phone].map(value => normalizePhoneNumber(value).normalized);
  if (!normalized.isValid || !registered.includes(normalized.normalized) ||
      !['WHATSAPP', 'TELEGRAM'].includes(channel) || !['tj', 'ru'].includes(language) ||
      typeof message !== 'string' || !message.trim() || message.length > 20000) {
    throw new AppError('Проверьте номер клиента, канал, язык и текст уведомления', 400);
  }
  return save(db, {
    operation_id: id, client_id: client.id, project_id: projectId ?? null, deal_id: deal?.id ?? null,
    created_by: req.user.id, channel, language, phone: normalized.normalized,
    message, status: requestStatus, parent_id: null,
    sms_event_id: smsEventId == null ? null : parseRequiredBigInt(smsEventId, 'smsEventId')
  });
});

export const confirmManualNotification = endpoint(async (db, req) => {
  const id = operationId(req.body?.operationId);
  const parent = await read(db.from(table).select(fields)
    .eq('id', parseRequiredBigInt(req.params.id)).eq('status', requestStatus).maybeSingle());
  if (!parent || String(parent.created_by) !== String(req.user.id)) {
    throw new AppError('Запись для подтверждения не найдена', 404);
  }
  requireProject(req.user, parent.project_id);
  const { id: parentId, created_at, ...details } = parent;
  return save(db, { ...details, operation_id: id, status: confirmedStatus, parent_id: parentId });
});
