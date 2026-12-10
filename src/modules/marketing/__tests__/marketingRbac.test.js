import { describe, it, expect } from 'vitest';
import {
  canAccessMarketing,
  canManageMarketingAccounts,
  filterBindingsByProjectAccess,
  hasProjectMarketingAccess,
} from '../rbac/marketingAccess.js';
import { SANDBOX_BINDINGS } from '../fixtures/metaSandbox.fixtures.js';

describe('Marketing RBAC & Project Scoping (access.v2 + user_project_access)', () => {
  it('allows global ADMIN/DIRECTOR with all_projects_access=true to see all bindings', () => {
    const director = {
      id: 2,
      role: 'DIRECTOR',
      is_active: 1,
      permissions: [],
      all_projects_access: true,
      allowed_project_ids: [],
    };
    expect(canAccessMarketing(director)).toBe(true);
    expect(canManageMarketingAccounts(director)).toBe(true);
    expect(filterBindingsByProjectAccess(director, SANDBOX_BINDINGS)).toHaveLength(2);
    expect(hasProjectMarketingAccess(director, 3)).toBe(true);
    expect(hasProjectMarketingAccess(director, 4)).toBe(true);
  });

  it('enforces fail-closed project scoping for employee assigned only to TOZON PLAZA (project_id=3)', () => {
    const plazaMarketer = {
      id: 11,
      role: 'MARKETING_MANAGER',
      is_active: 1,
      permissions: ['access.v2', 'marketing.view'],
      all_projects_access: false,
      allowed_project_ids: [3],
    };
    expect(canAccessMarketing(plazaMarketer)).toBe(true);
    expect(canManageMarketingAccounts(plazaMarketer)).toBe(false);

    const visible = filterBindingsByProjectAccess(plazaMarketer, SANDBOX_BINDINGS);
    expect(visible).toHaveLength(1);
    expect(visible[0].projectId).toBe(3);
    expect(hasProjectMarketingAccess(plazaMarketer, 3)).toBe(true);
    expect(hasProjectMarketingAccess(plazaMarketer, 4)).toBe(false);
  });

  it('blocks restricted employee with all_projects_access=false and empty allowed_project_ids', () => {
    const restricted = {
      id: 12,
      role: 'ADMIN',
      is_active: 1,
      permissions: ['access.v2', 'marketing.view'],
      all_projects_access: false,
      allowed_project_ids: [],
    };
    expect(canAccessMarketing(restricted)).toBe(true);
    expect(filterBindingsByProjectAccess(restricted, SANDBOX_BINDINGS)).toHaveLength(0);
    expect(hasProjectMarketingAccess(restricted, 3)).toBe(false);
  });

  it('denies access to inactive users and matrix users without marketing.view', () => {
    const salesManager = {
      id: 15,
      role: 'SALES_MANAGER',
      is_active: 1,
      permissions: ['access.v2', 'leads.view'],
      all_projects_access: true,
      allowed_project_ids: [],
    };
    expect(canAccessMarketing(salesManager)).toBe(false);
    expect(canManageMarketingAccounts(salesManager)).toBe(false);
    expect(filterBindingsByProjectAccess(salesManager, SANDBOX_BINDINGS)).toHaveLength(0);

    const inactiveAdmin = {
      id: 99,
      role: 'ADMIN',
      is_active: 0,
      permissions: ['*'],
      all_projects_access: true,
    };
    expect(canAccessMarketing(inactiveAdmin)).toBe(false);
  });
});
