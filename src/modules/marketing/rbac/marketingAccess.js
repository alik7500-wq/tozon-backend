import { hasSection, isMatrixUser } from '../../../middleware/sectionAccess.js';

export const MARKETING_PERMISSIONS = Object.freeze({
  VIEW: 'marketing.view',
  MANAGE: 'marketing.manage',
  ACCOUNTS: 'marketing.accounts',
  APPROVE: 'marketing.approve',
});

const DEFAULT_MARKETING_VIEW_ROLES = new Set(['ADMIN', 'DIRECTOR', 'MARKETING_MANAGER']);
const DEFAULT_MARKETING_ACCOUNTS_ROLES = new Set(['ADMIN', 'DIRECTOR']);

/**
 * Evaluates whether a CRM user may read Marketing dashboards/sync logs.
 * Honors existing access.v2 matrix first, then legacy role defaults.
 */
export function canAccessMarketing(user) {
  if (!user || !user.is_active) return false;
  if (isMatrixUser(user)) {
    return hasSection(user, MARKETING_PERMISSIONS.VIEW, false);
  }
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (perms.includes('*') || perms.includes(MARKETING_PERMISSIONS.VIEW)) return true;
  return DEFAULT_MARKETING_VIEW_ROLES.has(user.role);
}

/**
 * Evaluates whether a CRM user may connect/bind/disconnect Meta Ad Accounts.
 */
export function canManageMarketingAccounts(user) {
  if (!user || !user.is_active) return false;
  if (isMatrixUser(user)) {
    return hasSection(user, MARKETING_PERMISSIONS.ACCOUNTS, false)
      || hasSection(user, MARKETING_PERMISSIONS.VIEW, true);
  }
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (perms.includes('*') || perms.includes(MARKETING_PERMISSIONS.ACCOUNTS)) return true;
  return DEFAULT_MARKETING_ACCOUNTS_ROLES.has(user.role);
}

/**
 * Fail-closed project scoping aligned with R09 migration 066 (user_project_access).
 * Returns null if user has global project access (all_projects_access === true),
 * or a Set of allowed integer project IDs (empty Set = no projects allowed).
 */
export function getAllowedMarketingProjectIds(user) {
  if (!user || !user.is_active) return new Set();
  if (user.all_projects_access === true) return null;
  const raw = Array.isArray(user.allowed_project_ids) ? user.allowed_project_ids : [];
  return new Set(raw.map(Number).filter(n => Number.isInteger(n) && n > 0));
}

/**
 * Filters ad account <-> project bindings strictly to the user's allowed projects.
 */
export function filterBindingsByProjectAccess(user, bindings = []) {
  if (!canAccessMarketing(user)) return [];
  const allowed = getAllowedMarketingProjectIds(user);
  if (allowed === null) return [...bindings];
  return bindings.filter(b => allowed.has(Number(b.projectId)));
}

/**
 * Asserts a user can view a specific CRM project's marketing data.
 */
export function hasProjectMarketingAccess(user, projectId) {
  if (!canAccessMarketing(user)) return false;
  const allowed = getAllowedMarketingProjectIds(user);
  if (allowed === null) return true;
  return allowed.has(Number(projectId));
}
