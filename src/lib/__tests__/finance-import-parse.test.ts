import { describe, expect, it } from 'vitest';
import { guessMapping, parseAmountCell, parseRows, type RawCell } from '@/lib/finance-import-parse';
import { expenseInputSchema } from '@/lib/finance-expense-schema';

const parse = (headers: string[], rows: RawCell[][]) => parseRows(rows, 2, {
  mapping: guessMapping(headers), defaultCategory: 'אחר', assumeVatIncluded: true, noVatCategories: new Set(),
});
const amounts = (r: ReturnType<typeof parse>) => r.map(x => x.data?.סכום);
const H = ['תאריך', 'ספק', 'סכום'];

describe('parseAmountCell keeps the sign', () => {
  it.each<[RawCell, number | null]>([
    [-50, -50], ['-₪1,234.50', -1234.5], ['₪-50', -50], ['(50)', -50], ['50-', -50],
    ['\u200e-50', -50], ['\u221250', -50], ['1,234.50 ₪', 1234.5], [-0.001, 0], ['abc', null], ['', null],
  ])('%s → %s', (cell, want) => expect(parseAmountCell(cell)).toBe(want));
});

describe('parseRows with supplier credits', () => {
  it('a credit reduces the total, like SUM in Excel', () => {
    const r = parse(H, [['01/12/2026', 'א', 78583.83], ['02/12/2026', 'א', -8257]]);
    expect(amounts(r).reduce((s: number, n) => s + n!, 0)).toBeCloseTo(70326.83, 2);
  });
  it('VAT of a credit is negative', () => {
    expect(parse(H, [['01/12/2026', 'א', 1000], ['01/12/2026', 'א', -118]])[1].data).toMatchObject({ סכום: -118, מעמ: -18 });
  });
  it('net + VAT columns, no gross', () => {
    const r = parse(['תאריך', 'לפני מע"מ', 'מע"מ'], [['01/12/2026', 1000, 180], ['01/12/2026', -100, -18]]);
    expect(r[1].data).toMatchObject({ סכום: -118, מעמ: -18 });
  });
  it('a file with all expenses in minus is read as expenses', () => {
    expect(amounts(parse(H, [['01/12/2026', 'א', -500], ['02/12/2026', 'א', 100]]))).toEqual([500, -100]);
  });
  it('the totals row does not affect the sign', () => {
    const r = parse(H, [['01/12/2026', 'א', 100], ['סה"כ', '', -100]]);
    expect(r[0].data?.סכום).toBe(100);
    expect(r[1].ok).toBe(false);
  });
});

describe('expenseInputSchema', () => {
  const ok = (סכום: number, מעמ: number) => expenseInputSchema.safeParse({ תאריך: '2026-12-01', קטגוריה: 'אחר', סכום, מעמ }).success;
  it('accepts expenses and credits; rejects 0 and mismatched VAT', () => {
    expect([ok(118, 18), ok(-118, -18), ok(-118, 0)]).toEqual([true, true, true]);
    expect([ok(0, 0), ok(-118, 18), ok(118, -18), ok(10, 11), ok(-10, -11)]).toEqual([false, false, false, false, false]);
  });
});
