import { describe, it, expect } from 'vitest';
import { applyConversionPurpose, attachConversionPurpose } from '../modules/finance/conversionPurpose.js';

const main = { id: 1259, conversion_id: 'c1', conversion_expense_id: 1258, category: 'Строительные материалы', description: '[IDEMP:abc] Барои арматураи Ф 22', reference: 'РКО-1259' };
const mains = new Map([['c1', main]]);

describe('назначение ордеров автоконвертации', () => {
  it('списание и приход конвертации берут назначение основного РКО', () => {
    const rows = [
      { rawId: 1258, type: 'EXPENSE', conversion_id: 'c1', title: 'Списание на конвертацию', comment: 'Автоконвертация $1403 USD' },
      { rawId: 840, type: 'INCOME', conversion_id: 'c1', title: 'Поступление от конвертации', comment: 'Поступление от автоконвертации' },
      { rawId: 1259, type: 'EXPENSE', conversion_id: 'c1', title: 'Расход: Строительные материалы', comment: 'Барои арматураи Ф 22' },
      { rawId: 5, type: 'EXPENSE', conversion_id: 'other', title: 'Списание на конвертацию', comment: 'Обмен' },
    ];
    applyConversionPurpose(rows, mains, { idOf: r => r.rawId, kindOf: r => r.type });
    expect(rows[0].conversion_purpose).toBe('Барои арматураи Ф 22');
    expect(rows[0].conversion_main_title).toBe('Расход: Строительные материалы');
    expect(rows[0].conversion_main_reference).toBe('РКО-1259');
    expect(rows[1].conversion_purpose).toBe('Барои арматураи Ф 22');
    expect(rows[1].conversion_main_title).toBe(rows[2].title);
    expect(rows[2].conversion_purpose).toBeUndefined();
    expect(rows[3].conversion_purpose).toBeUndefined();
    expect(rows[0].comment).toBe('Автоконвертация $1403 USD');
  });

  it('загружает основные РКО одним запросом и ничего не пишет в базу', async () => {
    const calls = [];
    const q = { select(c) { calls.push(['select', c]); return q; }, in(...a) { calls.push(['in', ...a]); return q; }, not(...a) { calls.push(['not', ...a]); return q; }, neq(...a) { calls.push(['neq', ...a]); return Promise.resolve({ data: [main], error: null }); } };
    const db = { from(t) { calls.push(['from', t]); return q; } };
    const rows = [{ id: 1258, conversion_id: 'c1' }, { id: 7 }];
    await attachConversionPurpose(db, rows, { kindOf: () => 'EXPENSE' });
    expect(rows[0].conversion_purpose).toBe('Барои арматураи Ф 22');
    expect(calls.map(c => c[0])).toEqual(['from', 'select', 'in', 'not', 'neq']);
    expect(calls.some(c => ['insert', 'update', 'delete', 'upsert'].includes(c[0]))).toBe(false);
  });

  it('без конвертаций не обращается к базе', async () => {
    const db = { from() { throw new Error('не должно быть запроса'); } };
    await expect(attachConversionPurpose(db, [{ id: 1 }])).resolves.toEqual([{ id: 1 }]);
  });
});
