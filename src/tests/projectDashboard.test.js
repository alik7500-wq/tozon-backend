import { describe, it, expect } from 'vitest';
import { buildProjectDashboard, quarterKey, addDays, ProjectDashboardService } from '../modules/reports/projectDashboard.service.js';

const units = [
  { id: 1, status: 'SOLD', area_m2_x100: 5000, blockName: 'Блок А' },
  { id: 2, status: 'RESERVED', area_m2_x100: 6000, blockName: 'Блок А' },
  { id: 3, status: 'AVAILABLE', area_m2_x100: 7000, blockName: 'Блок Б' },
  { id: 4, status: 'SOLD', area_m2_x100: 4000, blockName: 'Блок Б' },
  { id: 5, status: 'AVAILABLE', unit_kind: 'PARKING', area_m2_x100: 2000, blockName: 'Блок А' },
  { id: 6, status: 'AVAILABLE', unit_kind: 'COMMERCIAL', area_m2_x100: 45000, blockName: 'Блок А' },
];
const deals = [
  { id: 10, unit_id: 1, status: 'SIGNED', payment_type: 'INSTALLMENT', sales_source: 'DIRECT', final_price_minor: 3000000, signed_at: '2026-11-05', deal_date: '2026-10-20' },
  { id: 11, unit_id: 4, status: 'SIGNED', payment_type: 'FULL', sales_source: 'MARKETER', final_price_minor: 2000000, deal_date: '2026-12-01' },
  { id: 12, unit_id: 2, status: 'RESERVED', payment_type: 'INSTALLMENT', sales_source: null, final_price_minor: 1000000 },
  { id: 13, unit_id: 3, status: 'CANCELLED', payment_type: 'FULL', final_price_minor: 500000 },
];
const payments = [
  { deal_id: 10, amount_minor: 500000, currency: 'USD', payment_date: '2026-11-05', status: 'ACTIVE' },
  { deal_id: 10, amount_minor: 930000, amount_usd: 1000, currency: 'TJS', payment_date: '2026-12-02', status: 'ACTIVE' },
  { deal_id: 10, amount_minor: 99999, currency: 'USD', payment_date: '2026-12-03', status: 'VOIDED' },
  { deal_id: 11, amount_minor: 2000000, currency: 'USD', payment_date: '2026-12-01', status: 'ACTIVE' },
  { deal_id: 13, amount_minor: 100000, currency: 'USD', payment_date: '2026-10-01', status: 'ACTIVE' },
];
const schedules = [
  { deal_id: 10, due_date: '2026-12-01', amount_minor: 100000, paid_amount_minor: 40000, status: 'OVERDUE' },
  { deal_id: 10, due_date: '2026-12-13', amount_minor: 100000, paid_amount_minor: 0, status: 'UPCOMING' },
  { deal_id: 10, due_date: '2027-02-01', amount_minor: 100000, paid_amount_minor: 0, status: 'UPCOMING' },
  { deal_id: 10, due_date: '2026-11-01', amount_minor: 100000, paid_amount_minor: 100000, status: 'PAID' },
  { deal_id: 10, due_date: '2026-10-01', amount_minor: 100000, paid_amount_minor: 0, status: 'CANCELLED' },
];

describe('buildProjectDashboard', () => {
  const r = buildProjectDashboard({ units, deals, payments, schedules, today: '2026-12-13' });

  it('counts signed contracts, received money and percent', () => {
    expect(r.kpi.signedCount).toBe(2);
    expect(r.kpi.contractsUsd).toBe(50000);
    expect(r.kpi.receivedUsd).toBe(26000);
    expect(r.kpi.receivedPercent).toBe(52);
    expect(r.kpi.reservedCount).toBe(1);
    expect(r.kpi.cancelledUsd).toBe(5000);
  });

  it('treats only past-due open schedule rows as overdue', () => {
    expect(r.kpi.overdueUsd).toBe(600);
    expect(r.kpi.overdueDeals).toBe(1);
    expect(r.kpi.next30Usd).toBe(1000);
    expect(r.kpi.futureUsd).toBe(2000);
    expect(r.futureByQuarter).toEqual([
      { quarter: '2026-Q4', amountUsd: 1000 },
      { quarter: '2027-Q1', amountUsd: 1000 },
    ]);
  });

  it('groups sales and units', () => {
    expect(r.salesByMonth.map((m) => m.month)).toEqual(['2026-10', '2026-12']);
    expect(r.salesByMonth[0].pricePerM2Usd).toBe(600);
    expect(r.unitsByBlock[0]).toMatchObject({ block: 'Блок А', total: 2, SOLD: 1, RESERVED: 1, AVAILABLE: 0 });
    expect(r.unitsByBlock[0].parking).toMatchObject({ total: 1, AVAILABLE: 1, availableAreaM2: 20 });
    expect(r.unitsByBlock[0].commercial).toMatchObject({ total: 1, AVAILABLE: 1, totalAreaM2: 450 });
    expect(r.unitsByBlock[1].parking.total).toBe(0);
    expect(r.salesSources).toEqual({ DIRECT: 1, MARKETER: 1, UNSPECIFIED: 1 });
    expect(r.receivedByMonth).toEqual([
      { month: '2026-11', amountUsd: 5000 },
      { month: '2026-12', amountUsd: 21000 },
    ]);
  });

  it('has date helpers', () => {
    expect(quarterKey('2027-05-02')).toBe('2027-Q2');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('allows only directors and admins', () => {
    expect(() => ProjectDashboardService.checkAccess({ role: 'SALES_MANAGER' })).toThrow();
    expect(() => ProjectDashboardService.checkAccess({ role: 'DIRECTOR' })).not.toThrow();
  });
});

describe('paymentsPlanFact', () => {
  const r = buildProjectDashboard({
    units: units.map((u) => ({ ...u, unit_number: `${u.id}` })),
    deals: deals.map((d) => (d.id === 10 ? { ...d, contract_number: 'A-10', leads: { full_name: 'Клиент Десять' } } : d)),
    payments,
    schedules,
    today: '2026-12-13',
  });
  const byMonth = Object.fromEntries(r.paymentsPlanFact.map((m) => [m.month, m]));

  it('puts the part not covered by the schedule into the contract month', () => {
    expect(byMonth['2026-10']).toMatchObject({ planUsd: 26000, factUsd: 0, deviationUsd: -26000, shortfallCount: 1 });
  });

  it('compares the plan with the money received in the same month', () => {
    expect(byMonth['2026-11']).toMatchObject({ planUsd: 1000, factUsd: 5000, deviationUsd: 4000, shortfallCount: 0 });
    expect(byMonth['2026-12']).toMatchObject({ planUsd: 22000, factUsd: 21000, deviationUsd: -1000, isCurrentMonth: true });
  });

  it('lists customers who paid less than planned, with their debt today', () => {
    expect(byMonth['2026-12'].shortfall).toEqual([
      {
        dealId: 10, contractNumber: 'A-10', clientName: 'Клиент Десять', block: 'Блок А', unitNumber: '1',
        dueDates: ['2026-12-01', '2026-12-13'], notYetDue: false,
        planUsd: 2000, factUsd: 1000, shortUsd: 1000, debtNowUsd: 22000, salesSource: 'DIRECT',
      },
    ]);
  });

  it('does not return future months', () => {
    expect(r.paymentsPlanFact.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
  });
});

describe('paymentForecast', () => {
  const mk = (id, n, from = '2026-09') => Array.from({ length: n }, (_, i) => {
    const m = Number(from.slice(5)) - 1 + i;
    const due = `${Number(from.slice(0, 4)) + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-10`;
    return { deal_id: id, due_date: due, amount_minor: 100000, paid_amount_minor: 0, status: 'UPCOMING' };
  });
  const u = [{ id: 1, blockName: 'А' }, { id: 2, blockName: 'А' }, { id: 3, blockName: 'Б' }];
  const d = [
    { id: 1, unit_id: 1, status: 'SIGNED', sales_source: 'MARKETER', final_price_minor: 1200000, deal_date: '2026-08-10' },
    { id: 2, unit_id: 2, status: 'SIGNED', final_price_minor: 1200000, deal_date: '2026-08-10' },
    { id: 3, unit_id: 3, status: 'SIGNED', final_price_minor: 1200000, deal_date: '2026-12-01' },
  ];
  const sch = [...mk(1, 12), ...mk(2, 12), ...mk(3, 12, '2027-01')];
  // deal 1 pays every installment on time (Sep..Dec = 4), deal 2 pays nothing
  const pay = ['2026-09-10', '2026-10-10', '2026-11-10', '2026-12-10'].map((date) => ({ deal_id: 1, amount_minor: 100000, currency: 'USD', payment_date: date, status: 'ACTIVE' }));
  const f = buildProjectDashboard({ units: u, deals: d, payments: pay, schedules: sch, today: '2026-12-15' }).paymentForecast;
  const c = Object.fromEntries(f.clients.map((x) => [x.dealId, x]));

  it('sorts customers by how they paid', () => {
    expect(c[1]).toMatchObject({ segment: 'onTime', paidPercent: 100, intervalMonths: 1, forecastPercent: 100, salesSource: 'MARKETER' });
    expect(c[2].salesSource).toBeNull();
    expect(c[2]).toMatchObject({ segment: 'nonPaying', paidPercent: 0, forecastPercent: 0 });
    expect(c[3]).toMatchObject({ segment: 'new', paidPercent: null, forecastPercent: 50 });
  });

  it('forecasts the open schedule times the customer share', () => {
    expect(f.portfolioPaidPercent).toBe(50);
    expect(f.months[0]).toMatchObject({ month: '2027-01', scheduleUsd: 3000, forecastUsd: 1500 });
    expect(f.months).toHaveLength(12);
  });
});

describe('projectDashboardWorkbook', () => {
  it('writes receipts, shortfall and forecast sheets ready for printing', async () => {
    const { projectDashboardWorkbook } = await import('../modules/reports/projectDashboardExcel.js');
    const ExcelJS = (await import('exceljs')).default;
    const data = {
      project: { name: 'ЖК TOZON PLAZA' }, asOf: '2026-12-15',
      paymentsPlanFact: [{ month: '2026-11', planUsd: 2000, factUsd: 1200, deviationUsd: -800, shortfallCount: 1, shortfallUsd: 800,
        shortfall: [{ dealId: 7, contractNumber: '0103', clientName: '=HYPERLINK("x")', block: 'Блок А', unitNumber: '38', dueDates: ['2026-11-26'], planUsd: 2000, factUsd: 1200, shortUsd: 800, debtNowUsd: 0, salesSource: 'MARKETER' }] }],
      paymentForecast: { portfolioPaidPercent: 50, totals: { debtNowUsd: 0 }, months: [{ month: '2027-01', scheduleUsd: 3000, forecastUsd: 1500 }],
        segments: [{ key: 'onTime', label: 'Платят вовремя', count: 1, paidPercent: 100, debtNowUsd: 0, scheduleUsd: 3000, forecastUsd: 1500 }],
        clients: [{ dealId: 7, segment: 'onTime', clientName: 'Иван', paidPercent: 100, intervalMonths: 1, scheduleUsd: 3000, forecastUsd: 1500, forecastPercent: 50, salesSource: 'DIRECT' }] },
    };
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await projectDashboardWorkbook(data));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Поступления', 'Не оплатили по плану', 'Прогноз', 'Прогноз по клиентам']);
    const pf = wb.getWorksheet('Поступления');
    expect(pf.getRow(5).values.slice(1, 6)).toEqual(['Ноябрь 2026', 2000, 1200, 0.6, -800]);
    expect(pf.getCell('A6').value).toBe('Итого');
    const sf = wb.getWorksheet('Не оплатили по плану');
    expect(sf.getCell('B5').value).toBe('\'=HYPERLINK("x")');
    expect(sf.getRow(4).values.at(-1)).toBe('Канал продаж');
    expect(sf.getRow(5).values.at(-1)).toBe('Через маркетолога');
    const fc = wb.getWorksheet('Прогноз по клиентам');
    expect(fc.getRow(4).values.at(-1)).toBe('Канал продаж');
    expect(fc.getRow(5).values.at(-1)).toBe('Напрямую');
    expect(sf.pageSetup.orientation).toBe('landscape');
    expect(sf.pageSetup.fitToWidth).toBe(1);
    expect(wb.getWorksheet('Прогноз').getRow(5).values.slice(1, 5)).toEqual(['Январь 2027', 3000, 1500, 0.5]);
  });
});

describe('salesByMonth with compensation contracts', () => {
  it('counts sales and compensation apart and lists the contracts', () => {
    const units = [{ id: 1, blockName: 'Блок А', unit_number: '5', area_m2_x100: 10000 }, { id: 2, blockName: 'Блок Б', unit_number: '9', area_m2_x100: 5000 }];
    const deals = [
      { id: 1, unit_id: 1, status: 'SIGNED', final_price_minor: 5000000, deal_date: '2026-05-09', contract_number: '0016', leads: { full_name: 'Покупатель' } },
      { id: 2, unit_id: 2, status: 'SIGNED', final_price_minor: 0, deal_date: '2026-05-03', contract_number: '0017', leads: { full_name: 'Житель' } },
    ];
    const r = buildProjectDashboard({ units, deals, payments: [], schedules: [], today: '2026-12-15', compensationDealIds: [2] });
    const may = r.salesByMonth[0];
    expect(may).toMatchObject({ month: '2026-05', count: 2, salesCount: 1, compensationCount: 1, amountUsd: 50000, salesAmountUsd: 50000, compensationAmountUsd: 0, pricePerM2Usd: 500 });
    expect(may.contracts.map((c) => [c.contractNumber, c.isCompensation, c.clientName])).toEqual([['0017', true, 'Житель'], ['0016', false, 'Покупатель']]);
    expect(may.contracts[1]).toMatchObject({ block: 'Блок А', unitNumber: '5', areaM2: 100, priceUsd: 50000, dealDate: '2026-05-09' });
    expect(r.buyers.map((b) => [b.contractNumber, b.status, b.isCompensation])).toEqual([['0017', 'SIGNED', true], ['0016', 'SIGNED', false]]);
  });
});

describe('listWorkbook', () => {
  it('writes one printable sheet from the columns and rows of a dashboard list', async () => {
    const { listWorkbook } = await import('../modules/reports/projectDashboardExcel.js');
    const ExcelJS = (await import('exceljs')).default;
    const buf = await listWorkbook({
      title: 'Оплата: Рассрочка',
      subtitle: 'ЖК TOZON PLAZA',
      landscape: true,
      columns: [{ title: 'Клиент', width: 30 }, { title: 'Сумма', fmt: 'usd' }, { title: 'Bad', fmt: 'evil' }],
      rows: [['=HYPERLINK("x")', 1500, 'ok'], ['Иванов', '2500.5', null]],
      total: ['Итого', 4000.5, null],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('Список');
    expect(ws.getCell(1, 1).value).toBe('Оплата: Рассрочка');
    expect(ws.getRow(4).values.slice(1)).toEqual(['Клиент', 'Сумма', 'Bad']);
    expect(ws.getCell(5, 1).value).toBe('\'=HYPERLINK("x")');
    expect(ws.getCell(6, 2).value).toBe(2500.5);
    expect(ws.getCell(7, 1).value).toBe('Итого');
    expect(ws.getCell(7, 2).value).toBe(4000.5);
    expect(ws.pageSetup.orientation).toBe('landscape');
  });

  it('refuses a list without columns', async () => {
    const { listWorkbook } = await import('../modules/reports/projectDashboardExcel.js');
    await expect(listWorkbook({ rows: [] })).rejects.toThrow();
  });
});
