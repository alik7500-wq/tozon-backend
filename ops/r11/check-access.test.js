import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { checkR11 } from './check-access.mjs';
import { requireVisualProject } from '../../src/modules/visual3d/projectScope.js';

it('protects current tables and future objects for both creator roles', async () => {
  const db = new PGlite();
  try {
    await checkR11(db);
  } finally {
    await db.close();
  }
}, 20000);

it('limits 3D inventory staff to explicitly granted projects', () => {
  const user = { role: 'SALES_MANAGER', permissions: ['inventory.view', 'inventory.project.7'] };
  expect(() => requireVisualProject(user, 7)).not.toThrow();
  expect(() => requireVisualProject(user, 8)).toThrow(expect.objectContaining({statusCode:403}));
  expect(() => requireVisualProject({role:'SALES_MANAGER', permissions:['*']}, 7))
    .toThrow(expect.objectContaining({statusCode:403}));
  expect(() => requireVisualProject({role:'DIRECTOR'}, 7)).toThrow(expect.objectContaining({statusCode:403}));
});
