// Ордера автоконвертации (списание на конвертацию и приход от конвертации)
// показывают то же назначение, что и основной расходный ордер, ради которого
// была конвертация. Данные в базе не меняются: связь берётся по conversion_id.

const CONVERSION_CATEGORY = 'Конвертация валюты';

const cleanText = (text) => String(text || '')
  .replace(/\[IDEMP:[^\]]+\]\s*/gi, '')
  .replace(/\[Касса:\s*[^\]]+\]\s*/gi, '')
  .trim();

export const mainExpenseTitle = (main) => `Расход: ${main.category || 'Прочее'}`;

// Основные РКО по набору conversion_id: строки расходов, которые не являются
// самим списанием на конвертацию и ссылаются на него через conversion_expense_id.
export async function loadConversionMains(db, conversionIds) {
  const ids = [...new Set((conversionIds || []).filter(Boolean).map(String))];
  const mains = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await db.from('expenses')
      .select('id, conversion_id, conversion_expense_id, category, description, recipient, reference')
      .in('conversion_id', chunk)
      .not('conversion_expense_id', 'is', null)
      .neq('category', CONVERSION_CATEGORY);
    if (error) throw error;
    (data || []).forEach(row => { if (!mains.has(String(row.conversion_id))) mains.set(String(row.conversion_id), row); });
  }
  return mains;
}

// Добавляет к строкам конвертации поля с назначением основного ордера.
// idOf и kindOf говорят, как у строки взять id и тип (EXPENSE или INCOME).
export function applyConversionPurpose(rows, mains, { idOf = r => r.id, kindOf = () => 'EXPENSE' } = {}) {
  (rows || []).forEach(row => {
    const convId = row.conversion_id;
    if (!convId) return;
    const main = mains.get(String(convId));
    if (!main) return;
    if (kindOf(row) === 'EXPENSE' && String(idOf(row)) === String(main.id)) return;
    row.conversion_purpose = cleanText(main.description) || null;
    row.conversion_main_title = mainExpenseTitle(main);
    row.conversion_main_category = main.category || 'Прочее';
    row.conversion_main_reference = main.reference || `РКО-${main.id}`;
    row.conversion_main_id = main.id;
  });
  return rows;
}

export async function attachConversionPurpose(db, rows, options) {
  const ids = (rows || []).map(r => r.conversion_id).filter(Boolean);
  if (!ids.length) return rows;
  const mains = await loadConversionMains(db, ids);
  return applyConversionPurpose(rows, mains, options);
}
