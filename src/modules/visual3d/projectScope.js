import { AppError } from '../../shared/errors/errorHandler.js';
import { hasSection } from '../../middleware/sectionAccess.js';

export function requireVisualProject(user, projectId) {
  const id = String(projectId ?? '');
  if (!/^[1-9]\d*$/.test(id)) throw new AppError('Некорректный ЖК', 400);
  if (['ADMIN', 'DIRECTOR'].includes(user?.role)) return;
  if (!hasSection(user, 'inventory.view') || !user?.permissions?.includes(`inventory.project.${id}`)) {
    throw new AppError('Нет доступа к 3D-сценам этого ЖК', 403);
  }
}
