import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { protect, restrictTo, checkPermission } from '../../middleware/auth.middleware.js';
import { LeadsRepository } from '../leads/leads.repository.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { parseRequiredBigInt } from '../../utils/idNormalizer.js';
import { settings, identity, request, history, phone, privileged } from './moizvonki.js';
import { getServiceDB, getDB } from '../../db/connection.js';
import { normalizeTaskDueFields } from '../tasks/tasks.repository.js';
import { isCallAiConfigured } from './callAiResultSchema.js';
import { CallAiWorkerService } from './callAiWorker.service.js';

const ALLOWED_CONFIRM_TASK_TYPES = new Set(['CALL', 'MEETING', 'SHOWING', 'FOLLOW_UP', 'OTHER']);

function computeEnqueueFingerprint({ actorUserId, leadId, externalCallId, communicationId }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({
      actor_user_id: Number(actorUserId),
      lead_id: Number(leadId),
      external_call_id: externalCallId || null,
      communication_id: communicationId ? Number(communicationId) : null
    }))
    .digest('hex');
}

const getSafeDB = () => {
  try { return getServiceDB(); } catch { return getDB(); }
};

export function createCallsRouter({
  getDb = getSafeDB,
  protectMw = protect,
  restrictToMw = restrictTo,
  checkPermissionMw = checkPermission,
  leadsRepo = LeadsRepository,
  moizvonkiHistory = history
} = {}) {
const router = express.Router();
router.use(protectMw);
router.use(rateLimit({
  windowMs: 60000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Слишком много запросов звонков. Подождите минуту' }
}));

async function verifyProjectAccess(req, lead) {
  const isGlobalAdmin = req.user?.role === 'ADMIN' && req.user?.all_projects_access !== false;
  if (isGlobalAdmin || req.user?.all_projects_access === true) {
    return true;
  }
  if (!lead?.interested_project_id) {
    return false;
  }
  const db = getDb();
  const { data: accessRow, error } = await db
    .from('user_project_access')
    .select('can_view')
    .eq('user_id', req.user.id)
    .eq('project_id', lead.interested_project_id)
    .maybeSingle();
  if (error) {
    throw new AppError('Ошибка проверки проектных прав доступа', 503);
  }
  return accessRow?.can_view === true;
}

async function accessibleLeadById(req, rawLeadId, write = false) {
  const permissions = Array.isArray(req.user.permissions) ? req.user.permissions : [];
  const hasPerm =
    privileged(req.user) ||
    permissions.includes('*') ||
    permissions.includes('leads.manage') ||
    (permissions.includes('leads.view') && !write);
  if (!hasPerm) {
    throw new AppError('Недостаточно прав для работы со звонками', 403);
  }

  const lead = await leadsRepo.findById(parseRequiredBigInt(rawLeadId, 'id'));
  if (!lead) throw new AppError('Клиент не найден', 404);

  if (!privileged(req.user) && String(lead.responsible_user_id) !== String(req.user.id)) {
    throw new AppError('Нет доступа к звонкам этого клиента', 403);
  }

  const hasProjectAccess = await verifyProjectAccess(req, lead);
  if (!hasProjectAccess) {
    throw new AppError('Нет проектного доступа к звонкам этого клиента', 403);
  }
  return lead;
}

async function accessibleLead(req, write = false) {
  return accessibleLeadById(req, req.params.id, write);
}

router.get('/leads/:id', async (req, res, next) => {
  try {
    const lead = await accessibleLead(req);
    const data = await moizvonkiHistory(req.user, [lead.phone, lead.secondary_phone]);
    res.set('Cache-Control', 'no-store').json({ status: 'success', data });
  } catch (error) { next(error); }
});

router.post('/leads/:id/dial', async (req, res, next) => {
  try {
    const lead = await accessibleLead(req, true);
    const number = phone(req.body.secondary === true ? lead.secondary_phone : lead.phone);
    if (!number) throw new AppError('У клиента не указан корректный телефон', 400);
    const config = settings();
    const who = identity(req.user, config);
    await request(config, who.email, 'calls.make_call', { to: number });
    res.json({ status: 'success', data: { message: 'Команда набора передана на ваш телефон. Это ещё не подтверждение соединения' } });
  } catch (error) { next(error); }
});

// F-20: Diagnostics & manual single-batch worker run (worker disabled by default)
router.get('/ai-analyses/diagnostics', restrictToMw('ADMIN', 'DIRECTOR'), checkPermissionMw('settings.view'), async (_req, res, next) => {
  try {
    const data = await CallAiWorkerService.getDiagnostics();
    res.json({ status: 'success', data });
  } catch (error) { next(error); }
});

router.post('/ai-analyses/run-once', restrictToMw('ADMIN'), checkPermissionMw('settings.manage'), async (req, res, next) => {
  try {
    const rawIgnoreEnabled = req.body?.ignore_enabled;
    if (rawIgnoreEnabled !== undefined && typeof rawIgnoreEnabled !== 'boolean') {
      throw new AppError('Поле ignore_enabled должно быть boolean', 400);
    }
    const data = await CallAiWorkerService.runOnce({
      workerId: `api_${req.user?.id || 'admin'}`,
      batchSize: Math.min(20, Math.max(1, Number(req.body?.batch_size || 5))),
      ignoreEnabled: rawIgnoreEnabled === true,
      actorUserId: req.user?.id || null
    });
    res.json({ status: 'success', data });
  } catch (error) { next(error); }
});

// F-20: Call AI Analysis endpoints (honest status: NOT_CONFIGURED / NO_RECORDING / QUEUED / PROCESSING / READY / FAILED)
router.get('/leads/:id/ai-analyses', async (req, res, next) => {
  try {
    const lead = await accessibleLead(req);
    const db = getDb();
    const aiConfigured = isCallAiConfigured();
    const { data, error } = await db
      .from('call_ai_analyses')
      .select('*')
      .eq('lead_id', lead.id)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ status: 'success', data: { aiConfigured, analyses: data || [] } });
  } catch (error) { next(error); }
});

router.get('/ai-analyses/:analysisId', async (req, res, next) => {
  try {
    const analysisId = parseRequiredBigInt(req.params.analysisId, 'analysisId');
    const db = getDb();
    const { data: analysis, error } = await db
      .from('call_ai_analyses')
      .select('*')
      .eq('id', analysisId)
      .maybeSingle();
    if (error) throw error;
    if (!analysis) throw new AppError('Анализ не найден', 404);

    // Re-check current lead & project access on every read (revoked access never reveals results)
    await accessibleLeadById(req, analysis.lead_id, false);
    res.json({ status: 'success', data: { analysis } });
  } catch (error) { next(error); }
});

router.post('/leads/:id/ai-analyses', async (req, res, next) => {
  try {
    const lead = await accessibleLead(req, true);
    const db = getDb();
    const aiConfigured = isCallAiConfigured();

    let communicationId = null;
    let externalCallId = req.body?.external_call_id ? String(req.body.external_call_id).trim() : null;

    if (req.body?.communication_id !== undefined && req.body?.communication_id !== null) {
      communicationId = parseRequiredBigInt(req.body.communication_id, 'communication_id');
      const { data: comm, error: commErr } = await db
        .from('lead_communications')
        .select('id, lead_id, external_event_id')
        .eq('id', communicationId)
        .maybeSingle();
      if (commErr) throw commErr;
      if (!comm || String(comm.lead_id) !== String(lead.id)) {
        throw new AppError('Звонок не принадлежит выбранному лиду', 404);
      }
      if (!externalCallId && comm.external_event_id) {
        externalCallId = String(comm.external_event_id);
      }
    }

    const requestFingerprint = computeEnqueueFingerprint({
      actorUserId: req.user.id,
      leadId: lead.id,
      externalCallId,
      communicationId
    });
    const rawKey = req.body?.idempotency_key ? String(req.body.idempotency_key).trim() : null;

    if (rawKey) {
      const { data: existingByKey, error: keyErr } = await db
        .from('call_ai_analyses')
        .select('*')
        .eq('idempotency_key', rawKey)
        .maybeSingle();
      if (keyErr) throw keyErr;
      if (existingByKey) {
        // Verify access to the ACTUAL analysis.lead_id before returning anything!
        await accessibleLeadById(req, existingByKey.lead_id, true);
        if (existingByKey.request_fingerprint && existingByKey.request_fingerprint !== requestFingerprint) {
          return res.status(409).json({
            status: 'error',
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Ключ идемпотентности уже использован для другого запроса анализа'
          });
        }
        return res.status(200).json({ status: 'success', data: { analysis: existingByKey, alreadyQueued: true } });
      }
    }

    // Deduplicate active or already-completed analyses for the same call/communication
    if (externalCallId) {
      const { data: existing } = await db
        .from('call_ai_analyses')
        .select('*')
        .eq('lead_id', lead.id)
        .eq('external_call_id', externalCallId)
        .in('status', ['QUEUED', 'PROCESSING', 'READY'])
        .maybeSingle();
      if (existing) {
        return res.status(200).json({ status: 'success', data: { analysis: existing, alreadyQueued: true } });
      }
    }
    if (communicationId) {
      const { data: existingComm } = await db
        .from('call_ai_analyses')
        .select('*')
        .eq('lead_id', lead.id)
        .eq('communication_id', communicationId)
        .in('status', ['QUEUED', 'PROCESSING', 'READY'])
        .maybeSingle();
      if (existingComm) {
        return res.status(200).json({ status: 'success', data: { analysis: existingComm, alreadyQueued: true } });
      }
    }

    // Never trust client-supplied recording_url; verify recording from Moizvonki call history
    let hasVerifiedRecording = false;
    if (aiConfigured && externalCallId && process.env.MOIZVONKI_ENABLED === 'true') {
      const hist = await moizvonkiHistory(req.user, [lead.phone, lead.secondary_phone]);
      const matched = (hist.calls || []).find((c) => String(c.id) === externalCallId);
      if (!matched) {
        throw new AppError('Запись звонка не найдена у провайдера для данного клиента', 404);
      }
      hasVerifiedRecording = Boolean(matched.recording);
    }

    const status = !aiConfigured ? 'NOT_CONFIGURED' : !hasVerifiedRecording ? 'NO_RECORDING' : 'QUEUED';
    const errorCode = status === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : status === 'NO_RECORDING' ? 'NO_RECORDING' : null;
    const idempotencyKey = rawKey || `ai_call_${lead.id}_${externalCallId || communicationId || Date.now()}`;

    const { data, error } = await db
      .from('call_ai_analyses')
      .insert([{
        lead_id: lead.id,
        project_id: lead.interested_project_id || null,
        communication_id: communicationId,
        external_call_id: externalCallId,
        requested_by: req.user.id,
        request_fingerprint: requestFingerprint,
        status,
        error_code: errorCode,
        checklist_version: 'v1.0',
        idempotency_key: idempotencyKey
      }])
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        const { data: dupByKey } = await db
          .from('call_ai_analyses')
          .select('*')
          .eq('idempotency_key', idempotencyKey)
          .maybeSingle();
        if (dupByKey) {
          await accessibleLeadById(req, dupByKey.lead_id, true);
          if (dupByKey.request_fingerprint && dupByKey.request_fingerprint !== requestFingerprint) {
            return res.status(409).json({
              status: 'error',
              code: 'IDEMPOTENCY_CONFLICT',
              message: 'Ключ идемпотентности уже использован для другого запроса анализа'
            });
          }
          return res.status(200).json({ status: 'success', data: { analysis: dupByKey, alreadyQueued: true } });
        }
        if (externalCallId) {
          const { data: dupCall } = await db
            .from('call_ai_analyses')
            .select('*')
            .eq('lead_id', lead.id)
            .eq('external_call_id', externalCallId)
            .in('status', ['QUEUED', 'PROCESSING', 'READY'])
            .maybeSingle();
          if (dupCall) {
            return res.status(200).json({ status: 'success', data: { analysis: dupCall, alreadyQueued: true } });
          }
        }
        if (communicationId) {
          const { data: dupComm } = await db
            .from('call_ai_analyses')
            .select('*')
            .eq('lead_id', lead.id)
            .eq('communication_id', communicationId)
            .in('status', ['QUEUED', 'PROCESSING', 'READY'])
            .maybeSingle();
          if (dupComm) {
            return res.status(200).json({ status: 'success', data: { analysis: dupComm, alreadyQueued: true } });
          }
        }
      }
      throw error;
    }

    res.status(status === 'QUEUED' ? 202 : 200).json({ status: 'success', data: { analysis: data } });
  } catch (error) { next(error); }
});

router.post('/ai-analyses/:analysisId/flag', async (req, res, next) => {
  try {
    if (!['ADMIN', 'DIRECTOR'].includes(req.user?.role)) {
      throw new AppError('Отметка ошибок ИИ доступна только руководителю или администратору', 403);
    }
    const analysisId = parseRequiredBigInt(req.params.analysisId, 'analysisId');
    const db = getDb();
    const { data: existing, error: fetchErr } = await db
      .from('call_ai_analyses')
      .select('*')
      .eq('id', analysisId)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existing) throw new AppError('Анализ не найден', 404);

    await accessibleLeadById(req, existing.lead_id, true);

    const { data, error } = await db
      .from('call_ai_analyses')
      .update({
        flagged_incorrect: true,
        flagged_reason: req.body?.reason || 'Отмечено руководителем',
        flagged_by: req.user.id,
        updated_at: new Date().toISOString()
      })
      .eq('id', analysisId)
      .select()
      .single();
    if (error) throw error;
    res.json({ status: 'success', data: { analysis: data } });
  } catch (error) { next(error); }
});

router.post('/ai-analyses/:analysisId/confirm-task', async (req, res, next) => {
  try {
    const analysisId = parseRequiredBigInt(req.params.analysisId, 'analysisId');
    const db = getDb();
    const { data: analysis, error } = await db
      .from('call_ai_analyses')
      .select('*')
      .eq('id', analysisId)
      .maybeSingle();
    if (error) throw error;
    if (!analysis) throw new AppError('Анализ не найден', 404);

    // Pre-check lead, project, and write permissions before task validation/RPC
    const lead = await accessibleLeadById(req, analysis.lead_id, true);

    const taskType = String(req.body?.type || analysis.suggested_next_step_json?.type || 'CALL').trim().toUpperCase();
    if (!ALLOWED_CONFIRM_TASK_TYPES.has(taskType)) {
      throw new AppError(`Недопустимый тип задачи: ${taskType}`, 400);
    }

    const title = String(
      req.body?.title || analysis.suggested_next_step_json?.title || `Следующий шаг по ИИ-анализу: ${lead.full_name}`
    ).trim();
    if (!title) {
      throw new AppError('Укажите заголовок задачи', 400);
    }

    const hasExplicitDueInput =
      req.body?.due_at !== undefined || req.body?.due_date !== undefined || req.body?.due_date_only !== undefined;
    const normalizedDue = normalizeTaskDueFields(
      hasExplicitDueInput
        ? {
            due_at: req.body?.due_at,
            due_date: req.body?.due_date,
            due_date_only: req.body?.due_date_only,
            timezone: req.body?.timezone || 'Asia/Dushanbe'
          }
        : {
            due_at: new Date(Date.now() + 2 * 3600000).toISOString(),
            due_date_only: false,
            timezone: 'Asia/Dushanbe'
          },
      null,
      { isCreate: true }
    );

    const isGlobalAdmin = req.user?.role === 'ADMIN' && req.user?.all_projects_access !== false;
    const { data: rpcRes, error: rpcErr } = await db.rpc('fn_confirm_call_ai_task', {
      p_analysis_id: analysisId,
      p_actor_user_id: Number(req.user.id),
      p_actor_role: String(req.user.role || ''),
      p_actor_all_projects: isGlobalAdmin || req.user?.all_projects_access === true,
      p_task_type: taskType,
      p_title: title,
      p_due_at: normalizedDue.due_at,
      p_due_date: normalizedDue.due_date,
      p_due_date_only: normalizedDue.due_date_only,
      p_timezone: normalizedDue.timezone || 'Asia/Dushanbe'
    });

    if (rpcErr) {
      throw new AppError(`Ошибка подтверждения задачи: ${rpcErr.message}`, 500);
    }
    if (!rpcRes || rpcRes.ok === false) {
      throw new AppError(rpcRes?.message || 'Не удалось подтвердить задачу', rpcRes?.status || 400);
    }

    if (rpcRes.already_confirmed) {
      return res.status(200).json({
        status: 'success',
        data: { analysis: rpcRes.analysis, task: rpcRes.task, alreadyConfirmed: true }
      });
    }

    res.status(201).json({
      status: 'success',
      data: { task: rpcRes.task, analysis: rpcRes.analysis, analysisId: rpcRes.analysis?.id || analysisId }
    });
  } catch (error) { next(error); }
});

return router;
}

export default createCallsRouter();
