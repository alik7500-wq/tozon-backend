import { expect, it } from 'vitest';
import { requireVisualProject } from '../../src/modules/visual3d/projectScope.js';

it('requires an individual project grant for staff, even in the DIRECTOR role', () => {
  for (const role of ['DIRECTOR', 'SALES_MANAGER', 'FINANCE_MANAGER']) {
    const user = { role, permissions: ['inventory.view', 'inventory.project.7'] };
    expect(() => requireVisualProject(user, 7)).not.toThrow();
    expect(() => requireVisualProject(user, 8)).toThrow(expect.objectContaining({ statusCode: 403 }));
    expect(() => requireVisualProject({ role, permissions: ['inventory.view'] }, 7)).toThrow(expect.objectContaining({ statusCode: 403 }));
  }
});

it('retains ADMIN access, validates IDs and requires section permission', () => {
  expect(() => requireVisualProject({ role: 'ADMIN' }, 8)).not.toThrow();
  expect(() => requireVisualProject({ role: 'ADMIN' }, 'invalid')).toThrow(expect.objectContaining({ statusCode: 400 }));
  expect(() => requireVisualProject({ role: 'SALES_MANAGER', permissions: ['inventory.project.8'] }, 8))
    .toThrow(expect.objectContaining({ statusCode: 403 }));
});
