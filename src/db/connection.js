import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const supabaseUrl = process.env.SUPABASE_URL;
const serverAccessEnabled = process.env.SUPABASE_SERVER_ACCESS === 'service_role';
const supabaseKey = process.env.SUPABASE_KEY;

if (!supabaseUrl || (!supabaseKey && !serverAccessEnabled)) {
  console.error('Missing SUPABASE_URL or SUPABASE_KEY in environment variables.');
  process.exit(1);
}

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';

function isServiceRoleJwt(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return false;
  const parts = rawKey.trim().split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

export const assertSafeTestDatabase = (customEnv = process.env) => {
  const isTestRuntime = customEnv.NODE_ENV === 'test'
    || customEnv.VITEST === 'true'
    || Boolean(customEnv.VITEST_WORKER_ID)
    || Boolean(customEnv.VITEST_POOL_ID);

  if (!isTestRuntime) {
    return true;
  }

  // Collect all possible database connection sources
  const sources = [
    customEnv.TEST_DATABASE_URL,
    customEnv.TEST_SUPABASE_URL,
    customEnv.DATABASE_URL,
    customEnv.SUPABASE_URL,
    customEnv.SUPABASE_SERVICE_ROLE_KEY,
    customEnv.PGHOST,
  ].filter(Boolean);

  // 1. Check for Production project ref or production host in ANY connection string
  for (const src of sources) {
    if (src.includes(PRODUCTION_PROJECT_REF) || src.includes('yeslzrrcwgcqfxhgbrqk.supabase.co')) {
      throw new Error('FATAL_TEST_DATABASE_IS_PRODUCTION');
    }
  }

  // 2. Forbid Production service_role JWTs inside test runtime
  const keyCandidates = [
    customEnv.SUPABASE_SERVICE_ROLE_KEY,
    customEnv.SUPABASE_KEY,
    customEnv.TEST_SUPABASE_SERVICE_ROLE_KEY,
  ].filter(Boolean);
  for (const key of keyCandidates) {
    if (isServiceRoleJwt(key)) {
      throw new Error('FATAL_TEST_PRODUCTION_SERVICE_ROLE_FORBIDDEN');
    }
  }

  // 3. Strict requirement: test runtime MUST specify dedicated TEST_DATABASE_URL or TEST_SUPABASE_URL
  const testConfig = customEnv.TEST_DATABASE_URL || customEnv.TEST_SUPABASE_URL;
  if (!testConfig) {
    throw new Error('TEST_DATABASE_CONFIGURATION_REQUIRED');
  }

  return true;
};

let db;
let serviceDb;

export const connectDB = () => {
  if (db) return db;

  // Enforce test database safety guard
  assertSafeTestDatabase();

  if (serverAccessEnabled) {
    db = getServiceDB();
    return db;
  }
  const activeUrl = process.env.NODE_ENV === 'test'
    ? (process.env.TEST_SUPABASE_URL || process.env.TEST_DATABASE_URL)
    : supabaseUrl;

  const activeKey = process.env.NODE_ENV === 'test'
    ? (process.env.TEST_SUPABASE_KEY || supabaseKey)
    : supabaseKey;

  db = createClient(activeUrl, activeKey);
  console.log('Connected to Supabase');
  
  return db;
};

export const getDB = () => {
  if (!db) {
    throw new Error('Database not initialized. Call connectDB first.');
  }
  return db;
};

export const getServiceDB = () => {
  if (serviceDb) return serviceDb;

  assertSafeTestDatabase();

  const rawKey = process.env.NODE_ENV === 'test'
    ? (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || process.env.TEST_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
    : process.env.SUPABASE_SERVICE_ROLE_KEY;

  const serviceRoleKey = rawKey ? rawKey.trim() : null;

  if (!serviceRoleKey || (serverAccessEnabled && serviceRoleKey === supabaseKey)) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY_REQUIRED: SUPABASE_SERVICE_ROLE_KEY is required for server-only operations');
  }

  const activeUrl = process.env.NODE_ENV === 'test'
    ? (process.env.TEST_SUPABASE_URL || process.env.TEST_DATABASE_URL || supabaseUrl)
    : supabaseUrl;

  serviceDb = createClient(activeUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  });
  return serviceDb;
};

