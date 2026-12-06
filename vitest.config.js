import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./scripts/test-network-guard.js'],
    env: {
      DOTENV_CONFIG_PATH: '/dev/null',
      SUPABASE_URL: 'http://127.0.0.1:1',
      SUPABASE_KEY: 'synthetic',
      JWT_SECRET: 'synthetic-local-test-secret'
    }
  }
});
