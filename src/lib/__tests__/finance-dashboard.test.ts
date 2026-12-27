import { describe, expect, it } from 'vitest';
import { buildPnl, toFinanceOrder, type Expense } from '@/lib/finance';
import { breakEven, buildAssignmentMap, buildFinanceDashboard, classifyExpense, isOutsideIncome, businessIncome } from '@/lib/finance-dashboard';
import { manualIncomeToFinanceOrder, type ManualIncome } from '@/lib/finance-manual-income';

const expense = (over: Partial<Expense>): Expense => ({
  id: 'e', תאריך: '2025-03-10', ספק_id: null, שם_ספק: null, קטגוריה: 'אחר', תיאור: null, סכום: 100, מעמ: 0,
  מספר_מסמך: null, אמצעי_תשלום: null, הערות: null, מקור: 'ידני', ...over,
});
const order = (net: number, date = '2025-03-05') => toFinanceOrder({
  id: 'o', מספר_הזמנה: '1', תאריך_הזמנה: date, תאריך_אספקה: date, סטטוס_הזמנה: 'חדשה', סטטוס_תשלום: 'שולם', סוג_הזמנה: 'רגיל',
  אופן_תשלום: 'אשראי', סך_הכל_לתשלום: net * 1.18, דמי_משלוח: 0, לקוח_id: 'c',
  לקוחות: { שם_פרטי: 'א', שם_משפחה: 'ב', סוג_לקוח: 'פרטי', פטור_ממעמ: false },
});
const map = buildAssignmentMap([
  { kind: 'category', name: 'אריזות', cls: 'cogs' },
  { kind: 'category', name: 'מיסים ואגרות', cls: 'operating' },
  { kind: 'supplier', name: 'ביטוח לאומי', cls: 'national_insurance' },
]);

describe('classifyExpense', () => {
  it('supplier exception wins over the category', () =>
    expect(classifyExpense({ קטגוריה: 'מיסים ואגרות', שם_ספק: ' ביטוח  לאומי ' }, map)).toEqual({ cls: 'national_insurance', assigned: true }));
  it('uses the category otherwise', () => expect(classifyExpense({ קטגוריה: 'אריזות', שם_ספק: 'x' }, map).cls).toBe('cogs'));
  it('unknown category → operating, reported as unassigned', () =>
    expect(classifyExpense({ קטגוריה: 'שכירות', שם_ספק: null }, map)).toEqual({ cls: 'operating', assigned: false }));
  it('the owner can override the raw-materials default', () =>
    expect(classifyExpense({ קטגוריה: 'ספקים וחומרי גלם', שם_ספק: null },
      buildAssignmentMap([{ kind: 'category', name: 'ספקים וחומרי גלם', cls: 'operating' }])).cls).toBe('operating'));
});

describe('buildFinanceDashboard', () => {
  const expenses = [
    expense({ קטגוריה: 'ספקים וחומרי גלם', סכום: 354, מעמ: 54 }),
    expense({ קטגוריה: 'אריזות', סכום: 100 }),
    expense({ קטגוריה: 'אריזות', סכום: -20, תאריך: '2025-04-01' }), // supplier credit
    expense({ קטגוריה: 'שכירות', סכום: 200 }),
    expense({ קטגוריה: 'מיסים ואגרות', שם_ספק: 'ביטוח לאומי', סכום: 50 }),
    expense({ קטגוריה: 'מס הכנסה', סכום: 40 }),
    expense({ קטגוריה: 'החזרי הלוואות', סכום: 30 }),
    expense({ קטגוריה: 'ציוד', סכום: 5000, השקעה_לטווח_ארוך: true }),
    expense({ סכום: 7000, קופה: 'קורסים' }),
  ];
  const orders = [order(1000), order(200, '2025-04-02')];
  const d = buildFinanceDashboard(orders, expenses, map, 2025, 'order', '2026-01-15');

  it('computes one month top to bottom', () => expect(d.months[2]).toMatchObject({
    revenue: 1000, cogs: 400, gross: 600, operating: 200, operatingProfit: 400,
    nationalInsurance: 50, incomeTax: 40, loans: 30, net: 280, longTerm: 5000, unassigned: ['שכירות'],
  }));
  it('a credit lowers its class', () => expect(d.months[3]).toMatchObject({ cogs: -20, gross: 220 }));
  it('net profit equals the P&L result, monthly and yearly', () => {
    const pnl = buildPnl(orders, expenses, 2025, 'order', '2026-01-15');
    expect(d.months.map(m => m.net)).toEqual(pnl.months.map(m => m.result));
    expect(d.totals.net).toBe(pnl.totals.result);
  });
});

describe('courses / home income', () => {
  const inc = (id: string, קטגוריה: string): ManualIncome => ({
    id, קטגוריה, תאריך: '2025-03-01', שם_לקוח: null, תיאור: null, סכום: 118, מעמ: 18, מספר_מסמך: null, אמצעי_תשלום: null, שולם: true, הערות: null,
  });
  it('stays out of the business revenue, orders stay in', () => {
    const manual = [inc('1', 'קורסים'), inc('2', 'סדנאות'), inc('3', 'אירועים')];
    const business = businessIncome([order(1000), ...manual.map(manualIncomeToFinanceOrder)], manual, [{ name: 'סדנאות', outside: true }]);
    expect(buildFinanceDashboard(business, [], map, 2025, 'order', '2026-01-15').totals.revenue).toBe(1100);
    expect(buildPnl(business, [], 2025, 'order', '2026-01-15').totals.income).toBe(1100);
    expect(business).toHaveLength(2);
  });
  it('the owner can mark a courses category as business', () =>
    expect(isOutsideIncome('קורסים', [{ name: 'קורסים', outside: false }])).toBe(false));
});

describe('breakEven', () => {
  const f = { revenue: 100_000, cogs: 50_000, gross: 50_000, operating: 60_000, operatingProfit: -10_000, nationalInsurance: 0, incomeTax: 0, loans: 0, net: -10_000 };
  it("the owner's example: 60,000 at 50% → 120,000", () => expect(breakEven(f, 1).sales).toBe(120_000));
  it('a year is averaged to one month', () => expect(breakEven(f, 12).sales).toBe(10_000));
  it('taxes and loans raise it', () => {
    const r = breakEven({ ...f, loans: 5_000 }, 1);
    expect([r.sales, r.operatingSales]).toEqual([130_000, 120_000]);
  });
  it('no revenue or no gross profit → not computable', () => {
    expect(breakEven({ ...f, revenue: 0, gross: -50_000 }, 1).sales).toBeNull();
    expect(breakEven({ ...f, cogs: 100_000, gross: 0 }, 1).sales).toBeNull();
  });
});
