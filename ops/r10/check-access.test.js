import { PGlite } from '@electric-sql/pglite';
import { it } from 'vitest';
import { checkAccess } from './check-access.mjs';

it('removes client access and preserves server operations and the units subscription prerequisite', async () => {
  const db = new PGlite();
  try {
    await checkAccess(db);
  } finally {
    await db.close();
  }
}, 20000);
