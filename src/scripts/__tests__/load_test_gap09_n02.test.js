import { describe, it, expect } from 'vitest';
import {
  N02_CRITERIA,
  MANDATORY_METRIC_KEYS,
  parseLoadConfig,
  checkEnvironmentSafety,
  computePercentile,
  summarizeLatencies,
  evaluateN02Pass
} from '../load-test-gap09-n02.mjs';

function makeAllPassingMetrics() {
  const fast = summarizeLatencies([10, 20, 30, 40, 50], 0, 0, 1000);
  const out = {};
  for (const k of MANDATORY_METRIC_KEYS) {
    out[k] = fast;
  }
  out.export_separate = summarizeLatencies([2100], 0, 0, 1000);
  return out;
}

const CLEAN_INVARIANTS = {
  duplicateWebhookLeads: 0,
  webhookResponseMismatches: 0,
  accessViolations: 0,
  capacityViolations: 0,
  outboxDuplicateEffects: 0,
  distributionAssignedCount: 5,
  outboxProcessedCount: 5,
  cleanupErrors: []
};

describe('GAP-09A.1 Load Test Harness (N-02 / A52)', () => {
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

  it('scales --baseline-leads * --scale, validates numeric args, and marks unknown baseline as SYNTHETIC_BENCHMARK / PARTIAL', () => {
    const synth = parseLoadConfig({}, []);
    expect(synth.baselineVolumeKnown).toBe(false);
    expect(synth.benchmarkMode).toBe('SYNTHETIC_BENCHMARK');
    expect(synth.totalLeads).toBe(1000);

    const scaled = parseLoadConfig({}, ['--baseline-leads', '1200', '--scale', '2']);
    expect(scaled.baselineVolumeKnown).toBe(true);
    expect(scaled.benchmarkMode).toBe('SCALED_FROM_BASELINE');
    expect(scaled.baseLeads).toBe(1200);
    expect(scaled.totalLeads).toBe(2400);

    expect(() => parseLoadConfig({}, ['--sessions', '3'])).toThrow(/Invalid parameter --sessions/);
    expect(() => parseLoadConfig({}, ['--baseline-leads', 'abc'])).toThrow(/Invalid parameter --baseline-leads/);

    const partialResult = evaluateN02Pass(makeAllPassingMetrics(), CLEAN_INVARIANTS, synth);
    expect(partialResult.passed).toBe(true);
    expect(partialResult.acceptanceStatus).toBe('PARTIAL');

    const fullResult = evaluateN02Pass(makeAllPassingMetrics(), CLEAN_INVARIANTS, scaled);
    expect(fullResult.passed).toBe(true);
    expect(fullResult.acceptanceStatus).toBe('PASS');
  });

  it('evaluates each mandatory endpoint separately and fails on skipped workers, cleanup errors, or slow single endpoint', () => {
    const metrics = makeAllPassingMetrics();
    metrics.lead_card_detail = summarizeLatencies([1600], 0, 0, 1000);
    const slowCard = evaluateN02Pass(metrics, CLEAN_INVARIANTS, { baselineVolumeKnown: true });
    expect(slowCard.passed).toBe(false);
    expect(slowCard.checks.readP95Ok).toBe(false);

    const skippedWorker = evaluateN02Pass(
      makeAllPassingMetrics(),
      { ...CLEAN_INVARIANTS, outboxProcessedCount: 0 },
      { baselineVolumeKnown: true }
    );
    expect(skippedWorker.passed).toBe(false);
    expect(skippedWorker.checks.workersProcessed).toBe(false);

    const cleanupFail = evaluateN02Pass(
      makeAllPassingMetrics(),
      { ...CLEAN_INVARIANTS, cleanupErrors: ['delete_leads: FK error'] },
      { baselineVolumeKnown: true }
    );
    expect(cleanupFail.passed).toBe(false);
    expect(cleanupFail.checks.invariantsOk).toBe(false);

    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(computePercentile(samples, 95)).toBe(95);
  });
});
