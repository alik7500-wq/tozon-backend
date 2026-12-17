import ExcelJS from 'exceljs';

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const INTERVAL = { 1: 'каждый месяц', 2: 'раз в 2 месяца', 3: 'раз в 3 мес. и реже' };
const NAVY = '173C55';
const USD = '#,##0 "$";-#,##0 "$";0 "$"';
const PCT = '0%';

const text = (v) => (v == null ? '' : String(v));
// Text that starts like a formula is kept as plain text, so a client name can never run as a formula.
const safe = (v) => (/^[=+@-]/.test(text(v)) ? `'${text(v)}` : text(v));
const monthName = (m) => (m ? `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : '');
const dateRu = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
const num = (n) => Math.round((Number(n) || 0) * 100) / 100;
const share = (a, b) => (b > 0 ? a / b : null);
const SRC = { DIRECT: 'Напрямую', MARKETER: 'Через маркетолога', UNSPECIFIED: 'Не указан' };
const srcText = (r) => SRC[r.salesSource || 'UNSPECIFIED'] || r.salesSource || '';
const unitText = (r) => [r.block, r.unitNumber != null ? `кв. ${r.unitNumber}` : null].filter(Boolean).join(', ');

function addTable(ws, startRow, columns, rows, { total, note } = {}) {
  const head = ws.getRow(startRow);
  head.values = columns.map((c) => c.title);
  head.height = 30;
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.font = { name: 'Arial', bold: true, size: 10, color: { argb: 'FFFFFF' } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  let r = startRow;
  rows.forEach((row, i) => {
    r += 1;
    const xr = ws.getRow(r);
    columns.forEach((c, j) => {
      const cell = xr.getCell(j + 1);
      const v = c.value(row);
      cell.value = c.fmt ? (v == null ? null : num(v)) : safe(v);
      if (c.fmt === 'usd') cell.numFmt = USD;
      if (c.fmt === 'pct') cell.numFmt = PCT;
      if (c.fmt === 'int') cell.numFmt = '0';
      if (c.fmt === 'area') cell.numFmt = '0.00';
      cell.font = { name: 'Arial', size: 10, color: { argb: c.red && c.red(row) ? 'B42318' : '25384A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i % 2 ? 'F0F5FA' : 'FFFFFF' } };
      cell.alignment = { vertical: 'middle', wrapText: !c.fmt, horizontal: c.fmt ? 'right' : 'left' };
      cell.border = { bottom: { style: 'hair', color: { argb: 'DBE4EC' } } };
    });
  });
  if (total) {
    r += 1;
    const xr = ws.getRow(r);
    columns.forEach((c, j) => {
      const cell = xr.getCell(j + 1);
      const v = total[c.key];
      if (j === 0) cell.value = 'Итого';
      else if (v != null) {
        cell.value = c.fmt ? num(v) : safe(v);
        if (c.fmt === 'usd') cell.numFmt = USD;
        if (c.fmt === 'pct') cell.numFmt = PCT;
      }
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: '0F1F2E' } };
      cell.alignment = { vertical: 'middle', horizontal: c.fmt ? 'right' : 'left' };
      cell.border = { top: { style: 'thin', color: { argb: NAVY } } };
    });
  }
  if (note) {
    r += 1;
    ws.mergeCells(r, 1, r, columns.length);
    ws.getCell(r, 1).value = note;
    ws.getCell(r, 1).font = { name: 'Arial', size: 9, italic: true, color: { argb: '5B6B7A' } };
    ws.getCell(r, 1).alignment = { wrapText: true, vertical: 'top' };
    ws.getRow(r).height = 30;
  }
  return r;
}

function newSheet(wb, name, title, subtitle, columns, { landscape = false } = {}) {
  const ws = wb.addWorksheet(name);
  ws.columns = columns.map((c) => ({ width: c.width }));
  ws.mergeCells(1, 1, 1, columns.length);
  ws.getCell(1, 1).value = title;
  ws.getCell(1, 1).font = { name: 'Arial', bold: true, size: 14, color: { argb: NAVY } };
  ws.getRow(1).height = 24;
  ws.mergeCells(2, 1, 2, columns.length);
  ws.getCell(2, 1).value = subtitle;
  ws.getCell(2, 1).font = { name: 'Arial', size: 9, color: { argb: '5B6B7A' } };
  ws.getCell(2, 1).alignment = { wrapText: true, vertical: 'top' };
  ws.getRow(2).height = 42;
  ws.views = [{ state: 'frozen', ySplit: 4, showGridLines: false }];
  ws.pageSetup = {
    paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
    printTitlesRow: '4:4', margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
  };
  ws.headerFooter.oddFooter = `&LTOZON CRM · ${name}&RСтраница &P из &N`;
  return ws;
}

export async function projectDashboardWorkbook(data) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TOZON CRM';
  wb.title = 'Дашборд проекта';
  const project = data?.project?.name || 'Проект';
  const asOf = dateRu(data?.asOf);
  const head = `${project} · данные на ${asOf} · суммы в долларах США`;

  // 0. Contracts by month: sales and residents of the demolished house (compensation)
  const sales = data?.salesByMonth || [];
  if (sales.length) {
    const PAY = { INSTALLMENT: 'Рассрочка', FULL: 'Полная оплата', PARTIAL_BARTER: 'Частично бартер', BARTER: 'Бартер' };
    const smCols = [
      { title: 'Месяц', width: 16, value: (m) => monthName(m.month) },
      { title: 'Продажи, сумма', key: 'sa', width: 16, fmt: 'usd', value: (m) => m.salesAmountUsd ?? m.amountUsd },
      { title: 'Продажи, договоров', key: 's', width: 12, fmt: 'int', value: (m) => m.salesCount ?? m.count },
      { title: 'Жители, сумма', key: 'ca', width: 14, fmt: 'usd', value: (m) => m.compensationAmountUsd || 0 },
      { title: 'Жители, договоров', key: 'c', width: 12, fmt: 'int', value: (m) => m.compensationCount || 0 },
      { title: 'Всего, сумма', key: 'a', width: 16, fmt: 'usd', value: (m) => m.amountUsd },
      { title: 'Цена за м², продажи', width: 13, fmt: 'usd', value: (m) => m.pricePerM2Usd },
    ];
    const t = (k) => sales.reduce((a, m) => a + (m[k] || 0), 0);
    const ws0 = newSheet(wb, 'Продажи', 'Продажи по месяцам', `${head}. Подписанные договоры по дате договора. Жители: квартиры жителям снесённого старого дома по договорам компенсации. Цена за м² считается только по продажам.`, smCols);
    addTable(ws0, 4, smCols, sales, { total: { sa: t('salesAmountUsd'), s: t('salesCount'), ca: t('compensationAmountUsd'), c: t('compensationCount'), a: t('amountUsd') } });

    const list = sales.flatMap((m) => (m.contracts || []).map((c) => ({ ...c, month: m.month })));
    const ctCols = [
      { title: 'Месяц', width: 15, value: (c) => monthName(c.month) },
      { title: 'Тип', width: 13, value: (c) => (c.isCompensation ? 'Жители' : 'Продажа') },
      { title: 'Договор', width: 10, value: (c) => c.contractNumber || `#${c.dealId}` },
      { title: 'Дата договора', width: 12, value: (c) => dateRu(c.dealDate) },
      { title: 'Клиент', width: 34, value: (c) => c.clientName || '' },
      { title: 'Квартира', width: 16, value: unitText },
      { title: 'Площадь, м²', width: 10, fmt: 'area', value: (c) => c.areaM2 },
      { title: 'Сумма договора', key: 'p', width: 14, fmt: 'usd', value: (c) => c.priceUsd },
      { title: 'Цена за м²', width: 11, fmt: 'usd', value: (c) => c.pricePerM2Usd },
      { title: 'Оплата', width: 15, value: (c) => PAY[c.paymentType] || '' },
      { title: 'Канал продаж', width: 17, value: srcText },
    ];
    const wsC = newSheet(wb, 'Договоры', 'Договоры по месяцам', `${head}. Продажи и договоры с жителями снесённого старого дома (компенсация).`, ctCols, { landscape: true });
    addTable(wsC, 4, ctCols, list, { total: { p: list.reduce((a, c) => a + (c.priceUsd || 0), 0) } });
    wsC.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + list.length, column: ctCols.length } };
  }

  // 0b. How people buy: payment type and sales channel, with the people behind each number
  const buyers = data?.buyers || [];
  if (buyers.length) {
    const PAY = { INSTALLMENT: 'Рассрочка', FULL: 'Полная оплата', PARTIAL_BARTER: 'Частично бартер', BARTER: 'Бартер', UNSPECIFIED: 'Не указан' };
    const group = (f, labels) => {
      const m = new Map();
      for (const b of buyers) {
        const k = f(b) || 'UNSPECIFIED';
        const g = m.get(k) || { name: labels[k] || k, n: 0, signed: 0, reserved: 0, residents: 0, usd: 0 };
        g.n += 1;
        if (b.status === 'RESERVED') g.reserved += 1; else g.signed += 1;
        if (b.isCompensation) g.residents += 1;
        g.usd += b.priceUsd || 0;
        m.set(k, g);
      }
      return [...m.values()].sort((a, b) => b.n - a.n);
    };
    const gCols = (title) => [
      { title, width: 22, value: (g) => g.name },
      { title: 'Всего', key: 'n', width: 10, fmt: 'int', value: (g) => g.n },
      { title: 'Договоров', key: 'signed', width: 11, fmt: 'int', value: (g) => g.signed },
      { title: 'Броней', key: 'reserved', width: 10, fmt: 'int', value: (g) => g.reserved },
      { title: 'Из них жители', key: 'residents', width: 11, fmt: 'int', value: (g) => g.residents },
      { title: 'Сумма', key: 'usd', width: 16, fmt: 'usd', value: (g) => g.usd },
    ];
    const tot = (rows) => ['n', 'signed', 'reserved', 'residents', 'usd'].reduce((a, k) => ({ ...a, [k]: rows.reduce((s, r) => s + r[k], 0) }), {});
    const byPay = group((b) => b.paymentType, PAY);
    const bySrc = group((b) => b.salesSource, SRC);
    const wsH = newSheet(wb, 'Как покупают', 'Как покупают', `${head}. Подписанные договоры и брони. Список людей за каждым числом на листе «Покупатели».`, gCols('Оплата'));
    let r = addTable(wsH, 4, gCols('Оплата'), byPay, { total: tot(byPay) });
    addTable(wsH, r + 2, gCols('Канал продаж'), bySrc, { total: tot(bySrc) });

    const STATUS = { SIGNED: 'Договор', RESERVED: 'Бронь' };
    const bCols = [
      { title: 'Оплата', width: 15, value: (b) => PAY[b.paymentType || 'UNSPECIFIED'] || b.paymentType },
      { title: 'Канал продаж', width: 15, value: (b) => SRC[b.salesSource || 'UNSPECIFIED'] || b.salesSource },
      { title: 'Клиент', width: 32, value: (b) => b.clientName || '' },
      { title: 'Тип', width: 10, value: (b) => (b.isCompensation ? 'Жители' : 'Продажа') },
      { title: 'Статус', width: 9, value: (b) => STATUS[b.status] || b.status || '' },
      { title: 'Договор', width: 9, value: (b) => b.contractNumber || `#${b.dealId}` },
      { title: 'Дата', width: 11, value: (b) => dateRu(b.dealDate) },
      { title: 'Квартира', width: 15, value: unitText },
      { title: 'Площадь, м²', width: 10, fmt: 'area', value: (b) => b.areaM2 },
      { title: 'Сумма', key: 'p', width: 13, fmt: 'usd', value: (b) => b.priceUsd },
    ];
    const order = (k, labels) => Object.keys(labels).indexOf(k || 'UNSPECIFIED');
    const list = [...buyers].sort((a, b) => order(a.paymentType, PAY) - order(b.paymentType, PAY)
      || order(a.salesSource, SRC) - order(b.salesSource, SRC)
      || String(a.dealDate || '').localeCompare(String(b.dealDate || '')));
    const wsB = newSheet(wb, 'Покупатели', 'Покупатели: оплата и канал продаж', `${head}. Подписанные договоры и брони. Отфильтруйте по столбцу «Оплата» или «Канал продаж», чтобы увидеть, кто стоит за каждым числом.`, bCols, { landscape: true });
    addTable(wsB, 4, bCols, list, { total: { p: list.reduce((a, b) => a + (b.priceUsd || 0), 0) } });
    wsB.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + list.length, column: bCols.length } };
  }

  // 1. Plan vs actual by month
  const pf = data?.paymentsPlanFact || [];
  const pfCols = [
    { title: 'Месяц', width: 18, value: (m) => monthName(m.month) },
    { title: 'По плану', key: 'plan', width: 16, fmt: 'usd', value: (m) => m.planUsd },
    { title: 'Фактически', key: 'fact', width: 16, fmt: 'usd', value: (m) => m.factUsd },
    { title: 'Выполнение', key: 'pct', width: 13, fmt: 'pct', value: (m) => share(m.factUsd, m.planUsd) },
    { title: 'Отклонение', key: 'dev', width: 16, fmt: 'usd', value: (m) => m.deviationUsd, red: (m) => m.deviationUsd < -0.5 },
    { title: 'Не оплатили по плану, клиентов', key: 'cnt', width: 16, fmt: 'int', value: (m) => m.shortfallCount },
  ];
  const plan = pf.reduce((a, m) => a + (m.planUsd || 0), 0);
  const fact = pf.reduce((a, m) => a + (m.factUsd || 0), 0);
  const ws1 = newSheet(wb, 'Поступления', 'Поступления от покупателей по месяцам', `${head}. План: платежи по графикам и первый взнос в месяце договора. Факт: активные платежи по подписанным договорам, без аннулированных.`, pfCols);
  addTable(ws1, 4, pfCols, pf, { total: { plan, fact, pct: share(fact, plan), dev: fact - plan } });

  // 2. Who did not pay according to plan
  const sf = pf.flatMap((m) => (m.shortfall || []).map((r) => ({ ...r, month: m.month })));
  const sfCols = [
    { title: 'Месяц', width: 15, value: (r) => monthName(r.month) },
    { title: 'Клиент', width: 36, value: (r) => r.clientName || '' },
    { title: 'Договор', width: 11, value: (r) => r.contractNumber || `#${r.dealId}` },
    { title: 'Квартира', width: 17, value: unitText },
    { title: 'Срок', width: 14, value: (r) => (r.dueDates || []).map(dateRu).join(', ') + (r.notYetDue ? ' (срок ещё не наступил)' : '') },
    { title: 'План', key: 'plan', width: 13, fmt: 'usd', value: (r) => r.planUsd },
    { title: 'Оплачено', key: 'fact', width: 13, fmt: 'usd', value: (r) => r.factUsd },
    { title: 'Недоплата', key: 'short', width: 13, fmt: 'usd', value: (r) => r.shortUsd, red: () => true },
    { title: 'Долг сегодня', width: 13, fmt: 'usd', value: (r) => r.debtNowUsd, red: (r) => r.debtNowUsd > 0.5 },
    { title: 'Канал продаж', width: 17, value: srcText },
  ];
  const ws2 = newSheet(wb, 'Не оплатили по плану', 'Клиенты, которые не оплатили по плану', `${head}. Оплачено: деньги, полученные в том же месяце. Долг сегодня: всё, что должно было поступить до ${asOf}, минус всё оплаченное.`, sfCols, { landscape: true });
  addTable(ws2, 4, sfCols, sf, { total: { plan: sf.reduce((a, r) => a + (r.planUsd || 0), 0), fact: sf.reduce((a, r) => a + (r.factUsd || 0), 0), short: sf.reduce((a, r) => a + (r.shortUsd || 0), 0) } });
  ws2.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + sf.length, column: sfCols.length } };

  const fc = data?.paymentForecast;
  if (fc) {
    // 3. Forecast by month and by payment behaviour
    const fcCols = [
      { title: 'Месяц', width: 22, value: (m) => monthName(m.month) },
      { title: 'По графику', key: 's', width: 16, fmt: 'usd', value: (m) => m.scheduleUsd },
      { title: 'Прогноз', key: 'f', width: 16, fmt: 'usd', value: (m) => m.forecastUsd },
      { title: 'Доля', key: 'p', width: 11, fmt: 'pct', value: (m) => share(m.forecastUsd, m.scheduleUsd) },
      { title: 'Разница', key: 'd', width: 16, fmt: 'usd', value: (m) => (m.forecastUsd || 0) - (m.scheduleUsd || 0), red: () => true },
    ];
    const months = fc.months || [];
    const s = months.reduce((a, m) => a + (m.scheduleUsd || 0), 0);
    const f = months.reduce((a, m) => a + (m.forecastUsd || 0), 0);
    const portfolio = fc.portfolioPaidPercent == null ? '' : `${Math.round(fc.portfolioPaidPercent)}%`;
    const ws3 = newSheet(wb, 'Прогноз', 'Прогноз поступлений на 12 месяцев', `${head}. Сколько реально придёт по графикам, если каждый клиент будет платить так же, как платил до сих пор. Клиент с 3 и более наступившими платежами: его собственная доля оплаты; с 1–2: среднее между его долей и долей по всем клиентам (${portfolio}); без истории: доля по всем клиентам. Накопленный долг ${Math.round(fc.totals?.debtNowUsd || 0).toLocaleString('ru-RU')} $ в прогноз не входит.`, fcCols);
    let r = addTable(ws3, 4, fcCols, months, { total: { s, f, p: share(f, s), d: f - s } });
    r += 3;
    ws3.getCell(r - 1, 1).value = 'Клиенты по тому, как они платят';
    ws3.getCell(r - 1, 1).font = { name: 'Arial', bold: true, size: 12, color: { argb: NAVY } };
    const segCols = [
      { title: 'Как платят', width: 22, value: (x) => x.label },
      { title: 'Клиентов', key: 'c', width: 16, fmt: 'int', value: (x) => x.count },
      { title: 'Оплатили от графика', width: 16, fmt: 'pct', value: (x) => (x.paidPercent == null ? null : x.paidPercent / 100) },
      { title: 'Долг сегодня', key: 'debt', width: 11, fmt: 'usd', value: (x) => x.debtNowUsd },
      { title: 'По графику, 12 мес.', key: 's', width: 16, fmt: 'usd', value: (x) => x.scheduleUsd },
      { title: 'Прогноз', key: 'f', width: 16, fmt: 'usd', value: (x) => x.forecastUsd },
    ];
    [22, 16, 16, 14, 16, 16].forEach((w, i) => { ws3.getColumn(i + 1).width = w; });
    const segs = fc.segments || [];
    const sum = (k) => segs.reduce((a, x) => a + (x[k] || 0), 0);
    addTable(ws3, r, segCols, segs, {
      total: { c: sum('count'), debt: sum('debtNowUsd'), s: sum('scheduleUsd'), f: sum('forecastUsd') },
      note: 'Прогноз верен, только если все полученные деньги внесены в CRM.',
    });

    // 4. Forecast by client
    const labels = Object.fromEntries(segs.map((x) => [x.key, x.label]));
    const order = Object.fromEntries(segs.map((x, i) => [x.key, i]));
    const clients = [...(fc.clients || [])].sort((a, b) => (order[a.segment] ?? 9) - (order[b.segment] ?? 9) || (b.scheduleUsd || 0) - (a.scheduleUsd || 0));
    const clCols = [
      { title: 'Как платят', width: 20, value: (c) => labels[c.segment] || c.segment },
      { title: 'Клиент', width: 34, value: (c) => c.clientName || '' },
      { title: 'Договор', width: 10, value: (c) => c.contractNumber || `#${c.dealId}` },
      { title: 'Квартира', width: 16, value: unitText },
      { title: 'Оплатили', width: 10, fmt: 'pct', value: (c) => (c.paidPercent == null ? null : c.paidPercent / 100) },
      { title: 'Как часто', width: 16, value: (c) => INTERVAL[c.intervalMonths] || '' },
      { title: 'Опоздание, дн.', width: 10, fmt: 'int', value: (c) => (c.avgDelayDays > 0 ? Math.round(c.avgDelayDays) : null) },
      { title: 'Последний платёж', width: 12, value: (c) => (c.lastPaymentDate ? dateRu(c.lastPaymentDate) : 'не было') },
      { title: 'Долг сегодня', key: 'debt', width: 13, fmt: 'usd', value: (c) => c.debtNowUsd, red: (c) => c.debtNowUsd > 0.5 },
      { title: 'По графику, 12 мес.', key: 's', width: 14, fmt: 'usd', value: (c) => c.scheduleUsd },
      { title: 'Прогноз', key: 'f', width: 13, fmt: 'usd', value: (c) => c.forecastUsd },
      { title: 'Прогноз, доля', width: 10, fmt: 'pct', value: (c) => (c.forecastPercent == null ? null : c.forecastPercent / 100) },
      { title: 'Канал продаж', width: 17, value: srcText },
    ];
    const csum = (k) => clients.reduce((a, c) => a + (c[k] || 0), 0);
    const ws4 = newSheet(wb, 'Прогноз по клиентам', 'Прогноз поступлений по каждому клиенту', `${head}. Оплатили: доля наступивших платежей рассрочки, которую клиент уже внёс. Как часто: обычный промежуток между месяцами с оплатой. Опоздание: на сколько дней в среднем позже срока.`, clCols, { landscape: true });
    addTable(ws4, 4, clCols, clients, { total: { debt: csum('debtNowUsd'), s: csum('scheduleUsd'), f: csum('forecastUsd') } });
    ws4.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + clients.length, column: clCols.length } };
  }

  return wb.xlsx.writeBuffer();
}

const LIST_FMTS = new Set(['usd', 'pct', 'int', 'area']);

/**
 * One printable sheet for a list the user opened on the dashboard (the window behind a clickable number).
 * The page sends the columns and the rows it shows; values are written as data, never as formulas.
 */
export async function listWorkbook(input) {
  const columns = Array.isArray(input?.columns) ? input.columns.slice(0, 20) : [];
  const rows = Array.isArray(input?.rows) ? input.rows.slice(0, 5000) : [];
  if (!columns.length) throw Object.assign(new Error('Нет столбцов для выгрузки'), { statusCode: 400 });
  const cols = columns.map((c, i) => ({
    title: text(c?.title).slice(0, 60) || `Столбец ${i + 1}`,
    key: String(i),
    width: Math.min(60, Math.max(6, Number(c?.width) || 14)),
    fmt: LIST_FMTS.has(c?.fmt) ? c.fmt : undefined,
    value: (r) => {
      const v = Array.isArray(r) ? r[i] : null;
      if (LIST_FMTS.has(c?.fmt)) return v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v);
      return v == null ? '' : text(v).slice(0, 500);
    },
  }));
  const title = text(input?.title).slice(0, 120) || 'Список';
  const subtitle = text(input?.subtitle).slice(0, 600);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TOZON CRM';
  wb.title = title;
  const ws = newSheet(wb, 'Список', title, subtitle, cols, { landscape: !!input?.landscape });
  let total;
  if (Array.isArray(input?.total)) {
    total = {};
    input.total.slice(0, cols.length).forEach((v, i) => {
      if (i > 0 && v != null && v !== '') total[String(i)] = cols[i].fmt ? Number(v) : text(v).slice(0, 200);
    });
  }
  addTable(ws, 4, cols, rows, { total });
  if (rows.length) ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: cols.length } };
  return wb.xlsx.writeBuffer();
}
