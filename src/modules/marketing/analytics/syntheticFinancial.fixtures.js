/**
 * M05.1 — Explicitly Marked Synthetic Financial Fixtures (NEVER real customer/financial data).
 *
 * Covers two isolated projects:
 * - Project 101 (TOZON PLAZA): full construction finance scenarios (down payment, installment,
 *   partial payment, early repayment, discount, refund, termination, barter, compensation unit,
 *   relocation with paid extra area, USD + TJS historical FX, multi-lead & multi-contract client,
 *   manual source override with audit, plus excluded test/MOCK/E2E records).
 * - Project 202 (TOZON TOWER): isolated project for cross-project leak testing.
 */
export function buildSyntheticFinancialDataset() {
  return {
    SYNTHETIC_FIXTURE_ONLY: true,
    fxRates: [
      { rateDate: '2026-10-01', usdToTjsRate: 10.60, sourceName: 'NBT_OFFICIAL_SYNTHETIC' },
      { rateDate: '2026-11-01', usdToTjsRate: 10.70, sourceName: 'NBT_OFFICIAL_SYNTHETIC' },
      { rateDate: '2026-12-01', usdToTjsRate: 10.80, sourceName: 'NBT_OFFICIAL_SYNTHETIC' },
    ],
    adSpends: [
      { projectId: 101, campaignId: 'camp_plaza_a', date: '2026-11-05', amountMinor: 100000, currency: 'USD' }, // $1,000.00
      { projectId: 101, campaignId: 'camp_plaza_b', date: '2026-11-15', amountMinor: 50000, currency: 'USD' },  // $500.00
      { projectId: 202, campaignId: 'camp_tower_x', date: '2026-11-10', amountMinor: 80000, currency: 'USD' },  // $800.00 (other ЖК!)
    ],
    leads: [
      // Client C1: repeat inquiries across 2 campaigns (First Touch = camp_plaza_a, Last Touch = camp_plaza_b)
      {
        leadId: 'L1', clientId: 'C1', projectId: 101, sourceCode: 'FACEBOOK_LEAD_ADS',
        adAccountId: 'act_1487124836940471', campaignId: 'camp_plaza_a', adsetId: 'as_1', adId: 'ad_1',
        stage: 'QUALIFIED', isQualified: true, createdAt: '2026-11-02T09:00:00Z',
      },
      {
        leadId: 'L2', clientId: 'C1', projectId: 101, sourceCode: 'INSTAGRAM_LEAD_ADS',
        adAccountId: 'act_1487124836940471', campaignId: 'camp_plaza_b', adsetId: 'as_2', adId: 'ad_2',
        stage: 'CONTRACTED', isQualified: true, createdAt: '2026-11-10T09:00:00Z',
      },
      // Client C2: direct sale, later has contract terminated with refund
      {
        leadId: 'L3', clientId: 'C2', projectId: 101, sourceCode: 'DIRECT',
        stage: 'CONTRACTED', isQualified: true, createdAt: '2026-11-04T10:00:00Z',
      },
      // Client C3: organic lead -> completed early repayment + barter + relocation
      {
        leadId: 'L4', clientId: 'C3', projectId: 101, sourceCode: 'ORGANIC',
        stage: 'CONTRACTED', isQualified: true, createdAt: '2026-11-06T11:00:00Z',
      },
      // Client C4: unqualified lead (tests CPL vs Qualified CPL)
      {
        leadId: 'L5', clientId: 'C4', projectId: 101, sourceCode: 'FACEBOOK_LEAD_ADS',
        campaignId: 'camp_plaza_a', stage: 'NEW', isQualified: false, createdAt: '2026-11-08T12:00:00Z',
      },
      // Excluded test / synthetic / E2E leads (MUST be excluded without deleting!)
      {
        leadId: 'L_TEST_1', clientId: 'C_TEST_1', projectId: 101, sourceCode: 'FACEBOOK_LEAD_ADS',
        formId: '1097543083291122', externalLeadId: '1155146997509754',
        stage: 'NEW', isQualified: true, createdAt: '2026-11-09T12:00:00Z', isSyntheticClient: true,
      },
      {
        leadId: 'L_TEST_2', clientId: 'C_TEST_2', projectId: 101, sourceCode: 'FACEBOOK_LEAD_ADS',
        externalLeadId: '4290489851190603', fullName: '<test lead: dummy data for full_name>',
        stage: 'CONTRACTED', isQualified: true, createdAt: '2026-11-09T13:00:00Z', isSyntheticClient: true,
      },
      {
        leadId: 'L_MOCK_3', clientId: 'C_MOCK_3', projectId: 101, sourceCode: 'FACEBOOK_LEAD_ADS',
        tags: ['MOCK'], stage: 'QUALIFIED', isQualified: true, createdAt: '2026-11-09T14:00:00Z', isSyntheticClient: true,
      },
      // Project 202 lead (MUST NEVER leak into Project 101!)
      {
        leadId: 'L_P202_1', clientId: 'C_P202_1', projectId: 202, sourceCode: 'FACEBOOK_LEAD_ADS',
        campaignId: 'camp_tower_x', stage: 'CONTRACTED', isQualified: true, createdAt: '2026-11-11T10:00:00Z',
      },
    ],
    contracts: [
      // Contract K1 (Client C1, ACTIVE installment, $60,000 list - $2,000 discount = $58,000 commercial)
      {
        contractId: 'K1', dealId: 'D1', clientId: 'C1', projectId: 101,
        contractKind: 'COMMERCIAL_SALE', status: 'ACTIVE',
        listPriceMinor: 6000000, discountMinor: 200000, currency: 'USD',
        signedAt: '2026-11-12T10:00:00Z',
      },
      // Contract K2 (Client C1 second apartment! COMPLETED early repayment, $40,000)
      {
        contractId: 'K2', dealId: 'D2', clientId: 'C1', projectId: 101,
        contractKind: 'COMMERCIAL_SALE', status: 'COMPLETED',
        listPriceMinor: 4000000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-20T10:00:00Z', recognizedAt: '2026-11-25T10:00:00Z',
      },
      // Contract K3 (Client C2, TERMINATED after refund — excluded from active contracts & value)
      {
        contractId: 'K3', dealId: 'D3', clientId: 'C2', projectId: 101,
        contractKind: 'COMMERCIAL_SALE', status: 'TERMINATED',
        listPriceMinor: 5000000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-14T10:00:00Z',
      },
      // Contract K4 (Client C3, BARTER_SETTLEMENT — $30,000, NEVER counted in Cash Collected)
      {
        contractId: 'K4', dealId: 'D4', clientId: 'C3', projectId: 101,
        contractKind: 'BARTER_SETTLEMENT', status: 'ACTIVE',
        listPriceMinor: 3000000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-16T10:00:00Z',
      },
      // Contract K5 (Client C3, COMPENSATION_UNIT — 0 commercial value & 0 recognized revenue)
      {
        contractId: 'K5', dealId: 'D5', clientId: 'C3', projectId: 101,
        contractKind: 'COMPENSATION_UNIT', status: 'COMPLETED',
        listPriceMinor: 4500000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-17T10:00:00Z',
      },
      // Contract K6 (Client C3, RELOCATION_WITH_PAID_AREA — only extra $10,000 paid area is commercial)
      {
        contractId: 'K6', dealId: 'D6', clientId: 'C3', projectId: 101,
        contractKind: 'RELOCATION_WITH_PAID_AREA', status: 'ACTIVE',
        listPriceMinor: 5500000, paidExtraAreaPriceMinor: 1000000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-18T10:00:00Z',
      },
      // Excluded test contract (MUST NEVER be counted!)
      {
        contractId: 'K_TEST', dealId: 'D_TEST', clientId: 'C_TEST_2', projectId: 101,
        contractKind: 'COMMERCIAL_SALE', status: 'COMPLETED',
        listPriceMinor: 9900000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-19T10:00:00Z', isTest: true,
      },
      // Project 202 contract (isolated!)
      {
        contractId: 'K_P202', dealId: 'D_P202', clientId: 'C_P202_1', projectId: 202,
        contractKind: 'COMMERCIAL_SALE', status: 'ACTIVE',
        listPriceMinor: 7500000, discountMinor: 0, currency: 'USD',
        signedAt: '2026-11-19T10:00:00Z',
      },
    ],
    payments: [
      // K1: Down payment $10,000 (USD) + partial TJS payment 53,500 TJS on 2026-11-15 (rate 10.70 -> $5,000.00)
      { paymentId: 'P1', contractId: 'K1', projectId: 101, paymentType: 'DOWN_PAYMENT', status: 'POSTED', amountMinor: 1000000, currency: 'USD', paymentDate: '2026-11-12T12:00:00Z' },
      { paymentId: 'P2', contractId: 'K1', projectId: 101, paymentType: 'PARTIAL_PAYMENT', status: 'POSTED', amountMinor: 5350000, currency: 'TJS', paymentDate: '2026-11-15T12:00:00Z' },
      // Reversed payment (MUST be ignored!)
      { paymentId: 'P2_REV', contractId: 'K1', projectId: 101, paymentType: 'INSTALLMENT', status: 'REVERSED', amountMinor: 500000, currency: 'USD', paymentDate: '2026-11-16T12:00:00Z' },
      // K2: Early repayment full $40,000
      { paymentId: 'P3', contractId: 'K2', projectId: 101, paymentType: 'EARLY_REPAYMENT', status: 'POSTED', amountMinor: 4000000, currency: 'USD', paymentDate: '2026-11-25T12:00:00Z' },
      // K3 (terminated): $5,000 paid then $5,000 refunded -> net cash 0
      { paymentId: 'P4', contractId: 'K3', projectId: 101, paymentType: 'DOWN_PAYMENT', status: 'POSTED', amountMinor: 500000, currency: 'USD', paymentDate: '2026-11-14T12:00:00Z' },
      { paymentId: 'P5', contractId: 'K3', projectId: 101, paymentType: 'REFUND', status: 'POSTED', amountMinor: 500000, currency: 'USD', paymentDate: '2026-11-18T12:00:00Z' },
      // K4 (barter): $30,000 BARTER_OFFSET -> NEVER counted in Cash Collected!
      { paymentId: 'P6', contractId: 'K4', projectId: 101, paymentType: 'BARTER_OFFSET', status: 'POSTED', amountMinor: 3000000, currency: 'USD', paymentDate: '2026-11-16T15:00:00Z' },
      // K6 (relocation paid area): $4,000 paid in cash
      { paymentId: 'P7', contractId: 'K6', projectId: 101, paymentType: 'DOWN_PAYMENT', status: 'POSTED', amountMinor: 400000, currency: 'USD', paymentDate: '2026-11-18T15:00:00Z' },
      // Project 202 payment (isolated!)
      { paymentId: 'P_P202', contractId: 'K_P202', projectId: 202, paymentType: 'DOWN_PAYMENT', status: 'POSTED', amountMinor: 2000000, currency: 'USD', paymentDate: '2026-11-20T12:00:00Z' },
    ],
    paymentSchedules: [
      // K1 overdue installment ($2,000 planned, $500 paid -> $1,500 overdue as of 2026-12-16)
      { contractId: 'K1', dueDate: '2026-12-01', plannedAmountMinor: 200000, paidAmountMinor: 50000, currency: 'USD', status: 'PARTIALLY_PAID' },
      // K1 future installment (not overdue)
      { contractId: 'K1', dueDate: '2027-01-01', plannedAmountMinor: 200000, paidAmountMinor: 0, currency: 'USD', status: 'PENDING' },
    ],
    sourceOverrides: [],
    verifiedProjectCosts: [], // Intentionally empty by default -> ROI MUST return N/A!
  };
}
