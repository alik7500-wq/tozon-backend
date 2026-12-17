import { AppError } from '../shared/errors/errorHandler.js';

export function allowedProjectIds(user) {
  if (user?.role === 'ADMIN') return null;
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  return permissions
    .map(permission => /^inventory\.project\.([1-9]\d*)$/.exec(permission)?.[1])
    .filter(Boolean);
}

export function requireProjectAccess(projectIds, projectId) {
  if (projectIds !== null && !projectIds.includes(String(projectId))) {
    throw new AppError('Нет доступа к этому ЖК', 403);
  }
}

export function dealProjectId(deal) {
  return deal.units?.floors?.sections?.buildings?.projects?.id;
}
