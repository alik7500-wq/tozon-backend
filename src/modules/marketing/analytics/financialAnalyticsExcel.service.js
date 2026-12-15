import ExcelJS from 'exceljs';

function moneyVal(minor) {
  if (minor === null || minor === undefined) return 'N/A';
  return Number((Number(minor) / 100).toFixed(2));
}

function ratioVal(obj) {
  if (!obj || obj.value === null || obj.value === undefined) return 'N/A';
  return obj.value;
}

/**
 * M05.2 — 7-Sheet Financial Analytics Excel Export (.xlsx).
 * Uses the EXACT dashboard payload from buildMarketingFinancialDashboard() so every
 * figure in Excel matches the Dashboard UI 1-to-1. Zero PII included.
 */
export async function buildFinancialAnalyticsExcelBuffer(dashboard) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TOZON CRM Marketing Analytics (M05.2)';
  wb.created = new Date();

  const cur = dashboard.meta.reportCurrency;
  const m = dashboard.overview.metrics;

  // Sheet 1: Финансовая сводка
  const ws1 = wb.addWorksheet('Финансовая сводка');
  ws1.addRow(['TOZON AI Marketing — Финансовая сводка', dashboard.meta.sandboxBadge]);
  ws1.addRow(['Период', `${dashboard.meta.periodFrom} — ${dashboard.meta.periodTo}`, 'Валюта', cur]);
  ws1.addRow(['Режим отчёта', dashboard.meta.reportMode, 'Модель атрибуции', dashboard.meta.attributionModel]);
  ws1.addRow([]);
  ws1.addRow(['Метрика', 'Значение', 'Валюта / Ед.', 'Примечание']);
  ws1.addRow(['Рекламные расходы (Ad Spend)', moneyVal(m.adSpendMinor), cur, '']);
  ws1.addRow(['Уникальные лиды', m.uniqueLeadsCount, 'чел.', 'Дедупликация по client_id']);
  ws1.addRow(['Целевые лиды', m.qualifiedLeadsCount, 'чел.', '']);
  ws1.addRow(['CPL', m.cpl.minor !== null ? moneyVal(m.cpl.minor) : 'N/A', cur, '']);
  ws1.addRow(['Qualified CPL', m.qualifiedCpl.minor !== null ? moneyVal(m.qualifiedCpl.minor) : 'N/A', cur, '']);
  ws1.addRow(['CAC', m.cac.minor !== null ? moneyVal(m.cac.minor) : 'N/A', cur, '']);
  ws1.addRow(['Заключённые договоры', m.activeContractsCount, 'шт.', 'Без расторжений и чистых компенсаций']);
  ws1.addRow(['Расторгнутые договоры', m.terminatedContractsCount, 'шт.', '']);
  ws1.addRow(['Стоимость действующих договоров (Contract Value)', moneyVal(m.activeContractValueMinor), cur, '']);
  ws1.addRow(['Признанная выручка (Recognized Revenue)', moneyVal(m.recognizedRevenueMinor), cur, 'Только завершённые коммерческие сделки']);
  ws1.addRow(['Фактические поступления (Cash Collected)', moneyVal(m.cashCollectedMinor), cur, 'Бартер и возвраты исключены']);
  ws1.addRow(['Задолженность покупателей (Receivables)', moneyVal(m.receivablesMinor), cur, '']);
  ws1.addRow(['Просроченная задолженность (Overdue Debt)', moneyVal(m.overdueDebtMinor), cur, '']);
  ws1.addRow(['ROAS (Recognized Revenue / Ad Spend)', ratioVal(m.roas.recognizedRevenueToAdSpend), 'x', '']);
  ws1.addRow(['Contract Value / Ad Spend', ratioVal(m.roas.contractValueToAdSpend), 'x', 'Не подменяет ROAS']);
  ws1.addRow(['Cash Collected / Ad Spend', ratioVal(m.roas.cashCollectedToAdSpend), 'x', '']);
  ws1.addRow(['ROI', m.roi.available ? m.roi.value : 'N/A', '%', m.roi.unavailableReason || '']);

  // Sheet 2: Воронка продаж
  const ws2 = wb.addWorksheet('Воронка продаж');
  ws2.addRow(['Этап', 'Количество', 'Конверсия этапа', 'Общая конверсия', 'Потери (шт.)', 'Потери (%)']);
  for (const st of dashboard.funnel.stages) {
    ws2.addRow([
      st.label,
      st.count,
      st.stepConversion?.display ?? 'N/A',
      st.overallConversion?.display ?? 'N/A',
      st.dropOffCount,
      st.dropOffRate?.display ?? 'N/A',
    ]);
  }

  // Sheet 3: Рекламные кампании
  const ws3 = wb.addWorksheet('Рекламные кампании');
  ws3.addRow([
    'Название', 'Канал', `Расходы (${cur})`, 'Уник. лиды', 'Целевые лиды',
    `CPL (${cur})`, `Qualified CPL (${cur})`, 'Встречи', 'Брони', 'Договоры',
    'Проданные кв.', `CAC (${cur})`, `Договоры (${cur})`, `Поступления (${cur})`,
    'ROAS', 'ROI',
  ]);
  for (const c of dashboard.campaigns) {
    ws3.addRow([
      c.name, c.channel, moneyVal(c.adSpendMinor), c.uniqueLeadsCount, c.qualifiedLeadsCount,
      c.cpl?.minor !== null ? moneyVal(c.cpl.minor) : 'N/A',
      c.qualifiedCpl?.minor !== null ? moneyVal(c.qualifiedCpl.minor) : 'N/A',
      c.meetingsCount, c.reservationsCount, c.contractsCount, c.apartmentsSoldCount,
      c.cac?.minor !== null ? moneyVal(c.cac.minor) : 'N/A',
      moneyVal(c.activeContractValueMinor), moneyVal(c.cashCollectedMinor),
      ratioVal(c.roas), c.roi?.available ? c.roi.value : 'N/A',
    ]);
  }

  // Sheet 4: Сравнение ЖК
  const ws4 = wb.addWorksheet('Сравнение ЖК');
  ws4.addRow(['ЖК', `Расходы (${cur})`, 'Уник. лиды', 'Договоры', `Contract Value (${cur})`, `Recognized (${cur})`, `Cash Collected (${cur})`, `Overdue (${cur})`]);
  for (const p of dashboard.projectsComparison) {
    ws4.addRow([
      p.name, moneyVal(p.adSpendMinor), p.uniqueLeadsCount, p.activeContractsCount,
      moneyVal(p.activeContractValueMinor), moneyVal(p.recognizedRevenueMinor),
      moneyVal(p.cashCollectedMinor), moneyVal(p.overdueDebtMinor),
    ]);
  }

  // Sheet 5: План-факт
  const ws5 = wb.addWorksheet('План-факт');
  const pf = dashboard.planFact;
  ws5.addRow(['Показатель', 'Значение']);
  ws5.addRow(['План компании (кв./мес)', pf.companyMonthlyTarget]);
  ws5.addRow(['Факт чистых продаж (кв.)', pf.actualNetSales]);
  ws5.addRow(['Расторгнутые договоры', pf.terminatedContractsCount]);
  ws5.addRow(['Выполнение (%)', pf.completionPct?.display ?? 'N/A']);
  ws5.addRow(['Отклонение от плана', pf.variance]);
  ws5.addRow(['Остаток до плана', pf.remaining]);
  ws5.addRow(['Необходимый темп (кв./день)', pf.requiredDailyPace?.display ?? 'N/A']);
  ws5.addRow(['Прогноз на конец месяца', pf.projectedEndOfMonth?.display ?? 'N/A']);
  ws5.addRow(['Примечание', pf.targetDistributionNotice]);

  // Sheet 6: Качество данных
  const ws6 = wb.addWorksheet('Качество данных');
  const dq = dashboard.dataQuality;
  ws6.addRow(['Параметр качества данных', 'Значение']);
  ws6.addRow(['Источник данных', dq.dataSource]);
  ws6.addRow(['Маркировка', dq.sandboxBadge]);
  ws6.addRow(['Дата обновления (UTC)', dq.lastUpdatedUtc]);
  ws6.addRow(['Статус миграции 091', dq.migration091Status]);
  ws6.addRow(['Отсутствующие валютные курсы', dq.missingFxRatesCount]);
  ws6.addRow(['Договоры без классификации', dq.unclassifiedContractsCount]);
  ws6.addRow(['Платежи без связи с договором', dq.orphanPaymentsCount]);
  ws6.addRow(['Лиды без атрибуции', dq.unattributedLeadsCount]);
  ws6.addRow(['Исключённые тестовые записи (всего)', dq.excludedTestRecords.total]);

  // Sheet 7: Методология расчётов
  const ws7 = wb.addWorksheet('Методология расчётов');
  ws7.addRow(['Метрика', 'Формула', 'Источник данных']);
  for (const def of dashboard.overview.definitions) {
    ws7.addRow([def.label, def.formula, def.source]);
  }

  return wb.xlsx.writeBuffer();
}
