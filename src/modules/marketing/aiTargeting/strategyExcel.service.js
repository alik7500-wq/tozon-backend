import ExcelJS from 'exceljs';
import { formatDushanbeDate } from '../adapters/meta/metaMarketingPlatform.adapter.js';

function toMoney(minor) {
  if (minor === null || minor === undefined) return '—';
  return Number((minor / 100).toFixed(2));
}

export async function buildStrategyMediaPlanExcelBuffer(strategyRecord) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TOZON AI Targeting Assistant (M03)';
  wb.created = new Date();

  const ws = wb.addWorksheet('Медиаплан стратегии', {
    views: [{ state: 'frozen', ySplit: 9 }],
  });

  const s = strategyRecord.strategy;
  const mp = s.mediaPlan;
  const currency = mp.currency || 'USD';

  ws.addRow([`TOZON AI Targeting — Медиаплан: ${strategyRecord.title}`]);
  ws.getRow(1).font = { bold: true, size: 13 };
  ws.addRow(['Проект:', s.productAnalysis.projectName]);
  ws.addRow(['Статус / Версия:', `${strategyRecord.status} (v${strategyRecord.version})`]);
  ws.addRow(['AI Провайдер:', s.isMock ? `${s.aiProvider} (Mock — гипотеза, не реальный OpenAI)` : s.aiProvider]);
  ws.addRow(['Бюджет / Длительность:', `${toMoney(mp.totalBudgetMinor)} ${currency} (${toMoney(mp.dailyBudgetMinor)} ${currency}/день × ${mp.durationDays} дн.)`]);
  ws.addRow(['География / Языки:', `${strategyRecord.inputParams.geography} · ${(strategyRecord.inputParams.languages || []).join(', ').toUpperCase()}`]);
  ws.addRow(['Дата выгрузки (Asia/Dushanbe):', formatDushanbeDate(new Date())]);
  ws.addRow([]);

  const header = ws.addRow([
    'Фаза',
    'Группа объявлений (Ad Set)',
    'Дней',
    `Дневной бюджет (${currency})`,
    `Итого бюджет (${currency})`,
    'Доля (%)',
    'Цель этапа',
  ]);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };

  for (const row of mp.rows) {
    ws.addRow([
      row.phase,
      row.adSetName,
      row.days,
      toMoney(row.dailyBudgetMinor),
      toMoney(row.totalBudgetMinor),
      row.sharePct,
      row.goal,
    ]);
  }

  const totalRow = ws.addRow([
    'ИТОГО',
    '',
    mp.durationDays,
    toMoney(mp.dailyBudgetMinor),
    toMoney(mp.totalBudgetMinor),
    100,
    'Прогнозные KPI являются гипотезами',
  ]);
  totalRow.font = { bold: true };
  totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

  [24, 38, 10, 22, 22, 12, 42].forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  return wb.xlsx.writeBuffer();
}
