import { describe, it, expect } from 'vitest';
import {
  N02_CRITERIA,
  parseLoadConfig,
  checkEnvironmentSafety,
  computePercentile,
  summarizeLatencies,
  evaluateN02Pass
} from '../load-test-gap09-n02.mjs';

describe('GAP-09A Load Test Harness (N-02 / A52)', () => {
  it('enforces exact N-02 criteria from TZ without altering thresholds', () => {
    expect(N02_CRITERIA).toEqual({
      readApiP95MsMax: 1500,
      pushEventP95MsMax: 3000,
      pollingEventP95MsMax: 7000,
      minBackendProcesses: 2,
      minUserSessions: 10
    });
  });

  it('returns NOT_RUN (exitCode 2) when test PostgreSQL/PostgREST is missing or production ref is present', () => {
    const missing = checkEnvironmentSafety({});
    expect(missing.ok).toBe(false);
    expect(missing.exitCode).toBe(2);
    expect(missing.status).toBe('NOT_RUN');

    const prod = checkEnvironmentSafety({
      TEST_DATABASE_URL: 'postgres://user:pass@yeslzrrcwgcqfxhgbrqk.supabase.co:5432/postgres',
      TEST_SUPABASE_URL: 'https://test.supabase.co',
      TEST_SUPABASE_SERVICE_ROLE_KEY: 'key'
    });
    expect(prod.ok).toBe(false);
    expect(prod.exitCode).toBe(2);
    expect(prod.reason).toMatch(/FATAL_PRODUCTION_REFERENCE_DETECTED/);
  });

  it('parameterizes volume and refuses to claim 2x vs production when baseline is unknown', () => {
    const cfg = parseLoadConfig({}, []);
    expect(cfg.baselineVolumeKnown).toBe(false);
    expect(cfg.scale).toBe(2);
    expect(cfg.sessions).toBeGreaterThanOrEqual(10);
    expect(cfg.backendProcesses).toBeGreaterThanOrEqual(2);
    expect(cfg.scaleCaveat).toMatch(/2x NOT claimed vs production/i);

    const withBaseline = parseLoadConfig({}, ['--baseline-leads', '1200', '--scale', '2']);
    expect(withBaseline.baselineVolumeKnown).toBe(true);
  });

  it('computes P50/P95/P99 and rejects PASS when correctness invariants fail despite fast latencies', () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100ms
    const summary = summarizeLatencies(samples, 0, 0, 1000);
    expect(computePercentile(samples, 50)).toBe(50);
    expect(computePercentile(samples, 95)).toBe(95);
    expect(computePercentile(samples, 99)).toBe(99);
    expect(summary.p95_ms).toBe(95);

    const fastMetrics = {
      list_and_filters: summary,
      board_and_columns: summary,
      counters_and_analytics: summary,
      updates_polling: summary,
      export_separate: summarizeLatencies([2100], 0, 0, 1000)
    };

    const cleanPass = evaluateN02Pass(fastMetrics, {
      duplicateWebhookLeads: 0,
      accessViolations: 0,
      capacityViolations: 0,
      outboxDuplicateEffects: 0,
      cleanupErrors: []
    });
    expect(cleanPass.passed).toBe(true);

    const dirtyFail = evaluateN02Pass(fastMetrics, {
      duplicateWebhookLeads: 0,
      accessViolations: 1,
      capacityViolations: 0,
      outboxDuplicateEffects: 0,
      cleanupErrors: []
    });
    expect(dirtyFail.passed).toBe(false);
    expect(dirtyFail.checks.invariantsOk).toBe(false);
  });
});
