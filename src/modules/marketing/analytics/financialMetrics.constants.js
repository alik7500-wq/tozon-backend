/**
 * M05.1 — Marketing Financial Analytics Constants & Test-Data Exclusion Rules.
 *
 * Financial invariants:
 * - All monetary values use integer minor units (100 minor = 1.00 USD or 1.00 TJS).
 * - Zero denominator ALWAYS returns null (formatted as 'N/A'), NEVER 0 or Infinity.
 * - Barter and compensation units are NEVER counted as Cash Collected or commercial revenue.
 * - ROI is NEVER computed without verified cost & net profit data.
 * - Test/synthetic/MOCK/E2E records are ALWAYS excluded from commercial analytics without deleting them.
 */

export const NA_VALUE = 'N/A';

export const SUPPORTED_CURRENCIES = Object.freeze(['USD', 'TJS']);

export const ATTRIBUTION_MODELS = Object.freeze({
  FIRST_TOUCH: 'FIRST_TOUCH',
  LAST_TOUCH: 'LAST_TOUCH',
});

export const REPORT_MODES = Object.freeze({
  OPERATIONAL_PERIOD: 'OPERATIONAL_PERIOD',
  ACQUISITION_COHORT: 'ACQUISITION_COHORT',
});

export const CONTRACT_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  COMPLETED: 'COMPLETED',
  TERMINATED: 'TERMINATED',
});

export const CONTRACT_KINDS = Object.freeze({
  COMMERCIAL_SALE: 'COMMERCIAL_SALE',
  COMPENSATION_UNIT: 'COMPENSATION_UNIT', // Non-commercial relocation compensation
  RELOCATION_WITH_PAID_AREA: 'RELOCATION_WITH_PAID_AREA', // Only extra paid area is commercial
  BARTER_SETTLEMENT: 'BARTER_SETTLEMENT', // Barter contract — excluded from Cash Collected
});

export const PAYMENT_TYPES = Object.freeze({
  DOWN_PAYMENT: 'DOWN_PAYMENT',
  INSTALLMENT: 'INSTALLMENT',
  PARTIAL_PAYMENT: 'PARTIAL_PAYMENT',
  EARLY_REPAYMENT: 'EARLY_REPAYMENT',
  REFUND: 'REFUND',
  BARTER_OFFSET: 'BARTER_OFFSET', // Non-cash barter settlement — NEVER included in Cash Collected
});

export const PAYMENT_STATUSES = Object.freeze({
  POSTED: 'POSTED',
  REVERSED: 'REVERSED',
});

export const LEAD_STAGES = Object.freeze([
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'MEETING',
  'RESERVED',
  'CONTRACTED',
  'LOST',
]);

export const DEFAULT_TEST_EXCLUSIONS = Object.freeze({
  formIds: Object.freeze(['1097543083291122']), // TOZON PLAZA — CRM Integration Test
  externalLeadIds: Object.freeze(['1155146997509754', '1027405279861596', '4290489851190603']),
  emails: Object.freeze(['test@fb.com', 'test.sandbox@example.com']),
  phonePrefixes: Object.freeze(['+992920000', '+992000000']),
  markerTags: Object.freeze(['TEST', 'SYNTHETIC', 'MOCK', 'E2E', 'SANDBOX_E2E']),
});

/**
 * Deterministic test-data detector.
 * Excludes test, synthetic, MOCK, and E2E records from commercial analytics WITHOUT deleting them.
 */
export function isTestAnalyticsRecord(record, exclusions = DEFAULT_TEST_EXCLUSIONS) {
  if (!record || typeof record !== 'object') return false;
  if (record.isTest === true || record.is_test === true || record.isSyntheticE2e === true) {
    return true;
  }
  const tags = Array.isArray(record.tags) ? record.tags.map(t => String(t).toUpperCase()) : [];
  if (tags.some(t => exclusions.markerTags.includes(t))) {
    return true;
  }
  const formId = String(record.formId || record.metaFormId || record.firstFormId || '').trim();
  if (formId && exclusions.formIds.includes(formId)) {
    return true;
  }
  const extLeadId = String(record.externalLeadId || record.leadgenId || record.firstExternalLeadId || '').trim();
  if (extLeadId && (exclusions.externalLeadIds.includes(extLeadId) || /^(leadgen_synth|lead_test|mock_)/i.test(extLeadId))) {
    return true;
  }
  const email = String(record.email || '').trim().toLowerCase();
  if (email && exclusions.emails.includes(email)) {
    return true;
  }
  const phone = String(record.phoneE164 || record.phone || '').trim();
  if (phone && exclusions.phonePrefixes.some(p => phone.startsWith(p))) {
    return true;
  }
  const name = String(record.fullName || record.name || '');
  if (/<test lead:\s*dummy data/i.test(name)) {
    return true;
  }
  return false;
}

/**
 * Safe integer currency conversion using historical FX rate on exact operation date.
 * Rate convention: 1 USD = rate TJS (e.g., 10.65 TJS per 1 USD).
 */
export function convertMinorAmount({ amountMinor, fromCurrency, toCurrency, usdToTjsRate }) {
  const amt = Math.round(Number(amountMinor || 0));
  if (fromCurrency === toCurrency) return amt;
  const rate = Number(usdToTjsRate);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`Missing or invalid historical FX rate for ${fromCurrency} -> ${toCurrency}`);
  }
  if (fromCurrency === 'USD' && toCurrency === 'TJS') {
    return Math.round(amt * rate);
  }
  if (fromCurrency === 'TJS' && toCurrency === 'USD') {
    return Math.round(amt / rate);
  }
  throw new Error(`Unsupported currency pair: ${fromCurrency} -> ${toCurrency}`);
}

export function safeDivideRatio(numerator, denominator, decimals = 4) {
  const den = Number(denominator);
  if (!Number.isFinite(den) || den <= 0) {
    return { value: null, display: NA_VALUE };
  }
  const num = Number(numerator || 0);
  const raw = num / den;
  const factor = 10 ** decimals;
  const rounded = Math.round(raw * factor) / factor;
  return { value: rounded, display: rounded };
}

export function safeDivideMinor(numeratorMinor, denominatorCount) {
  const den = Number(denominatorCount);
  if (!Number.isFinite(den) || den <= 0) {
    return { minor: null, display: NA_VALUE };
  }
  const minor = Math.round(Number(numeratorMinor || 0) / den);
  return { minor, display: (minor / 100).toFixed(2) };
}
