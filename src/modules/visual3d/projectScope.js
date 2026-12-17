import { AppError } from '../../shared/errors/errorHandler.js';
import { allowedProjectIds, requireProjectAccess } from '../../middleware/projectAccess.js';
import { hasSection } from '../../middleware/sectionAccess.js';

export function requireVisualProject(user, projectId) {
  const id = String(projectId ?? '');
  if (!/^[1-9]\d*$/.test(id)) throw new AppError('Некорректный ЖК', 400);
  if (user?.role === 'ADMIN') return;
  if (!hasSection(user, 'inventory.view')) {
    throw new AppError('Нет доступа к 3D-сценам этого ЖК', 403);
  }
  requireProjectAccess(allowedProjectIds(user), id);
}
