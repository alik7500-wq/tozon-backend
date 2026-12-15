/**
 * M05.3 — Automated Financial Reconciliation Engine (10 Control Checks between CRM Snapshot & Marketing Analytics).
 */
export function runFinancialReconciliation({ crmGroundTruth, analyticsResult }) {
  const m = analyticsResult.metrics;
  const sumAttributionContracts = (analyticsResult.attributionBreakdown || []).reduce(
    (acc, b) => acc + Number(b.activeContractValueMinor || 0),
    0,
  );
  const sumAttributionCash = (analyticsResult.attributionBreakdown || []).reduce(
    (acc, b) => acc + Number(b.cashCollectedMinor || 0),
    0,
  );

  const checks = [
    { key: 'ACTIVE_CONTRACT_VALUE', label: 'Сумма действующих договоров', expected: crmGroundTruth.activeContractValueMinor, actual: m.activeContractValueMinor },
    { key: 'COMMERCIAL_APARTMENTS_SOLD', label: 'Количество коммерчески проданных квартир', expected: crmGroundTruth.commercialApartmentsSold, actual: m.activeContractsCount },
    { key: 'CASH_COLLECTED', label: 'Фактические денежные поступления', expected: crmGroundTruth.cashCollectedMinor, actual: m.cashCollectedMinor },
    { key: 'NON_CASH_BARTER_SETTLEMENTS', label: 'Неденежные погашения (бартер)', expected: crmGroundTruth.barterOffsetMinor, actual: m.barterOffsetMinor },
    { key: 'RECEIVABLES', label: 'Дебиторская задолженность', expected: crmGroundTruth.receivablesMinor, actual: m.receivablesMinor },
    { key: 'OVERDUE_DEBT', label: 'Просроченная задолженность', expected: crmGroundTruth.overdueDebtMinor, actual: m.overdueDebtMinor },
    { key: 'REFUNDS', label: 'Возвраты', expected: crmGroundTruth.refundsMinor, actual: m.refundsMinor },
    { key: 'TERMINATED_CONTRACTS', label: 'Расторгнутые договоры', expected: crmGroundTruth.terminatedContractsCount, actual: m.terminatedContractsCount },
    { key: 'AD_SPEND', label: 'Рекламные расходы', expected: crmGroundTruth.adSpendMinor, actual: m.adSpendMinor },
    { key: 'ATTRIBUTION_ZERO_DOUBLE_COUNT', label: 'Распределение продаж по источникам (0 двойного учёта)', expected: m.activeContractValueMinor, actual: sumAttributionContracts },
    { key: 'ATTRIBUTION_CASH_ZERO_DOUBLE_COUNT', label: 'Распределение поступлений по источникам (0 двойного учёта)', expected: m.cashCollectedMinor, actual: sumAttributionCash },
  ].map(ch => ({
    ...ch,
    delta: Number(ch.actual) - Number(ch.expected),
    passed: Number(ch.actual) === Number(ch.expected),
  }));

  const discrepancies = checks.filter(c => !c.passed);

  return {
    reconciledAtUtc: new Date().toISOString(),
    isSyntheticSandbox: Boolean(analyticsResult.meta?.isSyntheticFixture),
    passed: discrepancies.length === 0,
    totalChecks: checks.length,
    passedChecks: checks.length - discrepancies.length,
    discrepanciesCount: discrepancies.length,
    checks,
    discrepancies,
  };
}
