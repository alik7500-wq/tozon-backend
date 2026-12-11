import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./src/test/sandboxDbSafetyGuard.setup.js'],
  },
});
