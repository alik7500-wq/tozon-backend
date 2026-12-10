import ExcelJS from 'exceljs';
import { formatDushanbeDate } from '../adapters/meta/metaMarketingPlatform.adapter.js';

function formatMoney(minor) {
  if (minor === null || minor === undefined) return '—';
  return Number((minor / 100).toFixed(2));
}

function formatRatio(val) {
  if (val === null || val === undefined) return '—';
  return Number(val);
}

/**
 * Builds an Excel (.xlsx) buffer for Marketing Campaigns with period, currency,
 * timezone (Asia/Dushanbe), data source metadata, and accurate non-summed reach.
 */
export async function buildCampaignsExcelBuffer({
  account,
  mode,
  period,
  summary,
  campaigns = [],
  exportedAt = new Date(),
}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TOZON CRM Marketing';
  wb.created = exportedAt;

  const ws = wb.addWorksheet('Кампании Meta', {
    views: [{ state: 'frozen', ySplit: 8 }],
  });

  const currency = account?.currency || 'USD';
  const sourceLabel = mode === 'live'
    ? 'Meta Marketing API (Live Read-Only, ads_read)'
    : 'Marketing Sandbox (Mock Data)';

  // Metadata header block
  ws.addRow(['TOZON CRM — Отчёт по рекламным кампаниям Meta']);
  ws.getRow(1).font = { bold: true, size: 14 };
  ws.addRow(['Проект:', 'ЖК TOZON PLAZA']);
  ws.addRow(['Рекламный аккаунт:', `${account?.name || '—'} (${account?.externalAccountId || '—'})`]);
  ws.addRow(['Период (Asia/Dushanbe):', `${period?.since || '—'} — ${period?.until || '—'}`]);
  ws.addRow(['Валюта / Часовой пояс:', `${currency} / ${account?.timezoneName || 'Asia/Dushanbe'}`]);
  ws.addRow(['Источник данных:', `${sourceLabel} · Выгружено: ${formatDushanbeDate(exportedAt)}`]);
  ws.addRow([]);

  // Table Header (Row 8)
  const headers = [
    'Название кампании',
    'Статус',
    'Цель',
    `Бюджет (${currency})`,
    `Расходы (${currency})`,
    'Показы',
    'Охват',
    'Клики по ссылкам',
    'CTR (%)',
    `CPC (${currency})`,
    `CPM (${currency})`,
    'Лиды',
    `CPL (${currency})`,
  ];
  const headerRow = ws.addRow(headers);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

  // Data Rows
  for (const c of campaigns) {
    const m = c.metrics || {};
    ws.addRow([
      c.name,
      c.effectiveStatus || c.status,
      c.objective,
      c.dailyBudgetMinor !== null && c.dailyBudgetMinor !== undefined
        ? formatMoney(c.dailyBudgetMinor)
        : (c.lifetimeBudgetMinor !== null && c.lifetimeBudgetMinor !== undefined ? formatMoney(c.lifetimeBudgetMinor) : '—'),
      formatMoney(m.spendMinor ?? 0),
      m.impressions ?? 0,
      m.reach ?? '—',
      m.inlineLinkClicks ?? 0,
      formatRatio(m.linkCtrPct ?? m.ctrPct),
      formatMoney(m.linkCpcMinor ?? m.cpcMinor),
      formatMoney(m.cpmMinor),
      m.platformLeads ?? 0,
      formatMoney(m.cplMinor),
    ]);
  }

  // Summary Row (uses Meta's period-aggregated account reach — NEVER sum of campaign reaches!)
  const totalRow = ws.addRow([
    'ИТОГО (агрегировано по периоду)',
    '',
    '',
    '',
    formatMoney(summary?.spendMinor ?? 0),
    summary?.impressions ?? 0,
    summary?.reach ?? '—',
    summary?.inlineLinkClicks ?? 0,
    formatRatio(summary?.linkCtrPct ?? summary?.ctrPct),
    formatMoney(summary?.linkCpcMinor ?? summary?.cpcMinor),
    formatMoney(summary?.cpmMinor),
    summary?.platformLeads ?? 0,
    formatMoney(summary?.cplMinor),
  ]);
  totalRow.font = { bold: true };
  totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

  // Set readable column widths
  const widths = [38, 14, 18, 15, 16, 12, 12, 18, 12, 14, 14, 10, 14];
  widths.forEach((w, idx) => { ws.getColumn(idx + 1).width = w; });

  return wb.xlsx.writeBuffer();
}
