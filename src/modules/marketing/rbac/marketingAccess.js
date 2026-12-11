import { hasSection, isMatrixUser } from '../../../middleware/sectionAccess.js';

export const MARKETING_PERMISSIONS = Object.freeze({
  VIEW: 'marketing.view',
  MANAGE: 'marketing.manage',
  ACCOUNTS: 'marketing.accounts',
  APPROVE: 'marketing.approve',
  STRATEGY_VIEW: 'marketing.strategy.view',
  STRATEGY_CREATE: 'marketing.strategy.create',
  STRATEGY_EDIT: 'marketing.strategy.edit',
  STRATEGY_APPROVE: 'marketing.strategy.approve',
  STRATEGY_EXPORT: 'marketing.strategy.export',
  LEADS_VIEW: 'marketing.leads.view',
  LEADS_MANAGE: 'marketing.leads.manage',
  ATTRIBUTION_VIEW: 'marketing.attribution.view',
  ATTRIBUTION_MANAGE: 'marketing.attribution.manage',
  FINANCE_VIEW: 'marketing.finance.view',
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
 * Evaluates granular M03 AI Targeting Strategy permissions.
 * IMPORTANT (M03 §10): Does NOT automatically grant new strategy permissions to
 * existing access.v2 matrix users — requires explicit grant of `marketing.strategy.*`.
 * Legacy wildcard (`*`) ADMIN/DIRECTOR accounts retain explicit administrative capability.
 */
export function hasStrategyPermission(user, permissionKey) {
  if (!user || !user.is_active) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];

  if (isMatrixUser(user)) {
    return perms.includes(permissionKey);
  }

  if (perms.includes('*') || perms.includes(permissionKey)) return true;

  // Non-matrix legacy fallback strictly scoped by role and action
  if (permissionKey === MARKETING_PERMISSIONS.STRATEGY_APPROVE) {
    return user.role === 'ADMIN' || user.role === 'DIRECTOR';
  }
  if (
    permissionKey === MARKETING_PERMISSIONS.STRATEGY_VIEW
    || permissionKey === MARKETING_PERMISSIONS.STRATEGY_CREATE
    || permissionKey === MARKETING_PERMISSIONS.STRATEGY_EDIT
    || permissionKey === MARKETING_PERMISSIONS.STRATEGY_EXPORT
  ) {
    return DEFAULT_MARKETING_VIEW_ROLES.has(user.role);
  }
  return false;
}

/**
 * Fail-closed project scoping aligned with R09 migration 066 (user_project_access).
 */
export function getAllowedMarketingProjectIds(user) {
  if (!user || !user.is_active) return new Set();
  if (user.all_projects_access === true) return null;
  const raw = Array.isArray(user.allowed_project_ids) ? user.allowed_project_ids : [];
  return new Set(raw.map(Number).filter(n => Number.isInteger(n) && n > 0));
}

export function filterBindingsByProjectAccess(user, bindings = []) {
  if (!canAccessMarketing(user)) return [];
  const allowed = getAllowedMarketingProjectIds(user);
  if (allowed === null) return [...bindings];
  return bindings.filter(b => allowed.has(Number(b.projectId)));
}

export function hasProjectMarketingAccess(user, projectId) {
  if (!canAccessMarketing(user)) return false;
  const allowed = getAllowedMarketingProjectIds(user);
  if (allowed === null) return true;
  return allowed.has(Number(projectId));
}

/**
 * Evaluates M04 Lead Ads & Attribution permissions (fail-closed, no auto-grant to existing matrix users).
 */
export function hasLeadAdsPermission(user, permissionKey) {
  if (!user || !user.is_active) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (isMatrixUser(user)) {
    return perms.includes(permissionKey);
  }
  if (perms.includes('*') || perms.includes(permissionKey)) return true;
  if (permissionKey === MARKETING_PERMISSIONS.LEADS_MANAGE || permissionKey === MARKETING_PERMISSIONS.ATTRIBUTION_MANAGE) {
    return user.role === 'ADMIN';
  }
  if (permissionKey === MARKETING_PERMISSIONS.FINANCE_VIEW) {
    return user.role === 'ADMIN' || user.role === 'DIRECTOR';
  }
  if (permissionKey === MARKETING_PERMISSIONS.LEADS_VIEW || permissionKey === MARKETING_PERMISSIONS.ATTRIBUTION_VIEW) {
    return DEFAULT_MARKETING_VIEW_ROLES.has(user.role);
  }
  return false;
}

export function hasProjectStrategyAccess(user, projectId, permissionKey) {
  if (!hasStrategyPermission(user, permissionKey)) return false;
  const allowed = getAllowedMarketingProjectIds(user);
  if (allowed === null) return true;
  return allowed.has(Number(projectId));
}
