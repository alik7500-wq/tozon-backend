import { getServiceDB, getDB } from '../db/connection.js';

function getSafeDB() {
  try {
    return getServiceDB();
  } catch {
    return getDB();
  }
}

async function defaultGetTaskById(taskId) {
  const db = getSafeDB();
  const { data, error } = await db
    .from('tasks')
    .select('id, due_at, due_date_only')
    .eq('id', taskId)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return data;
}

function blockResponse(res, code, message) {
  return res.status(503).json({
    status: 'error',
    code,
    message
  });
}

/**
 * Technical write-guard for compatible rollback mode (APP_ROLLBACK_COMPAT_MODE=true).
 * Blocks writes that bypass 060-074 invariants (Instagram idempotency, lead assignment/project access,
 * lead stage CAS/history, exact due_at task edits) while keeping read endpoints operational.
 */
export function createRollbackWriteGuard({
  isEnabled = () => process.env.APP_ROLLBACK_COMPAT_MODE === 'true',
  getTaskById = defaultGetTaskById
} = {}) {
  return async function rollbackWriteGuard(req, res, next) {
    if (!isEnabled()) {
      return next();
    }

    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }

    const path = req.path || '';
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    // 1. Block Instagram outbound sends in rollback mode (preserves UNKNOWN/CONFIRMED idempotency)
    if (method === 'POST' && path.startsWith('/api/integrations/instagram/send/')) {
      return blockResponse(
        res,
        'ROLLBACK_COMPAT_READ_ONLY_INSTAGRAM',
        'Отправка сообщений Instagram заблокирована на период режима совместимости отката'
      );
    }

    // 2. Block manual & automatic manager assignment / distribution settings mutations
    if (
      (method === 'POST' && path === '/api/leads/distribution/settings') ||
      (method === 'PATCH' && /^\/api\/leads\/\d+\/assign\/?$/.test(path))
    ) {
      return blockResponse(
        res,
        'ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED',
        'Изменение ответственного и настроек распределения заблокировано на период режима отката'
      );
    }

    // 3. Block stage/status transitions bypassing CAS & lead_stage_history
    if (method === 'PATCH' && /^\/api\/leads\/\d+\/status\/?$/.test(path)) {
      return blockResponse(
        res,
        'ROLLBACK_COMPAT_STAGE_BLOCKED',
        'Изменение этапа/статуса лида заблокировано на период режима отката'
      );
    }

    // 4. Block generic lead PUT/PATCH if payload mutates responsible_user_id, status, or stage
    if ((method === 'PUT' || method === 'PATCH') && /^\/api\/leads\/\d+\/?$/.test(path)) {
      if (Object.prototype.hasOwnProperty.call(body, 'responsible_user_id')) {
        return blockResponse(
          res,
          'ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED',
          'Изменение ответственного заблокировано на период режима отката'
        );
      }
      if (Object.prototype.hasOwnProperty.call(body, 'status') || Object.prototype.hasOwnProperty.call(body, 'stage')) {
        return blockResponse(
          res,
          'ROLLBACK_COMPAT_STAGE_BLOCKED',
          'Изменение этапа/статуса лида заблокировано на период режима отката'
        );
      }
    }

    // 5. Block due-date mutations on existing exact-time tasks (due_at IS NOT NULL AND due_date_only IS FALSE)
    const taskMatch = (method === 'PUT' || method === 'PATCH') ? path.match(/^\/api\/tasks\/(\d+)\/?$/) : null;
    if (
      taskMatch &&
      (Object.prototype.hasOwnProperty.call(body, 'due_date') ||
        Object.prototype.hasOwnProperty.call(body, 'due_at') ||
        Object.prototype.hasOwnProperty.call(body, 'due_date_only'))
    ) {
      try {
        const task = await getTaskById(Number(taskMatch[1]));
        if (task && task.due_at !== null && task.due_at !== undefined && task.due_date_only === false) {
          return blockResponse(
            res,
            'ROLLBACK_COMPAT_EXACT_TASK_DUE_BLOCKED',
            'Изменение срока задачи с точным временем заблокировано на период режима отката'
          );
        }
      } catch {
        return blockResponse(
          res,
          'ROLLBACK_COMPAT_TASK_CHECK_UNAVAILABLE',
          'Не удалось проверить режим срока задачи в режиме совместимости отката'
        );
      }
    }

    return next();
  };
}
