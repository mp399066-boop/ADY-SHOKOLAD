import { describe, expect, it } from 'vitest';
import {
  averageMonths, costOfOrders, defaultMonths, forecastMaterials, rowBill, shiftMonth, unitsToMake,
  type Bill, type Demand, type PastMonth, type StockedMaterial,
} from '@/lib/finance-forecast';
import type { CostRecipe, CostRow } from '@/lib/product-costs';

const mat = (id: string, unit: string, price: number | null, stock: number, min = 0, extra: Partial<StockedMaterial> = {}): StockedMaterial =>
  ({ id, שם_חומר_גלם: id, יחידת_מידה: unit, מחיר_ליחידה: price, תאריך_עדכון: null, stock, min, ...extra });
const order = (key: string | null, qty: number, period: 'before' | 'target' = 'target', deducted = true): Demand => ({ key, name: key ?? 'פריט ידני', qty, period, deducted });
const none = { before: 0, target: 0 };
// One cake: 500 g chocolate and a box.
const cake: Bill = { lump: 0, lines: [{ materialId: 'choc', qty: 500, unit: 'גרם' }, { materialId: 'box', qty: 1, unit: 'יחידה' }] };
const run = (over: Partial<Parameters<typeof forecastMaterials>[0]>) => forecastMaterials({
  demands: [], unspecifiedPetitFours: none, finishedStock: new Map([['sale_product:cake', -100]]),
  bills: new Map([['sale_product:cake', cake]]), materials: [mat('choc', 'ק"ג', 40, 2), mat('box', 'יחידה', 5, 100)], ...over,
});

describe('units still to make', () => {
  it('finished stock already has the orders taken off', () => {
    expect(unitsToMake(0, 10, 0, 4)).toEqual({ before: 0, target: 0 });    // enough was in stock
    expect(unitsToMake(0, 10, 0, -3)).toEqual({ before: 0, target: 3 });
    expect(unitsToMake(4, 10, 0, -6)).toEqual({ before: 4, target: 2 });   // earlier orders go first
    expect(unitsToMake(0, 10, 0, -500)).toEqual({ before: 0, target: 10 }); // old negative stock doesn't inflate it
  });
  it('orders that were not taken off the stock use it up here', () => {
    expect(unitsToMake(0, 10, 10, 4)).toEqual({ before: 0, target: 6 });
  });
});

describe('raw materials to buy', () => {
  it('need − stock at today’s price, with unit conversion', () => {
    const f = run({ demands: [order('sale_product:cake', 10)] });
    const choc = f.rows.find(r => r.id === 'choc')!;
    expect(choc).toMatchObject({ needed: 5, available: 2, buy: 3, cost: 120 });
    expect(f.rows.find(r => r.id === 'box')).toMatchObject({ buy: 0, cost: 0 });
    expect(f.ordersCost).toBe(120);
  });
  it('orders due earlier use the stock first, but are not in this month’s cost', () => {
    const f = run({ demands: [order('sale_product:cake', 4, 'before'), order('sale_product:cake', 10)] });
    expect(f.rows.find(r => r.id === 'choc')).toMatchObject({ needed: 5, available: 0, buy: 5, cost: 200 });
  });
  it('tops up to the minimum after the orders, counted separately', () => {
    const f = run({ demands: [order('sale_product:cake', 10)], materials: [mat('choc', 'ק"ג', 40, 2, 3), mat('box', 'יחידה', 5, 12, 10)] });
    expect(f.ordersCost).toBe(120);
    expect(f.rows.map(r => [r.id, r.topUp])).toEqual([['choc', 3], ['box', 8]]);
    expect(f.topUpCost).toBe(160);
  });
  it('prices with VAT count before VAT', () => {
    const f = run({ demands: [order('sale_product:cake', 10)], materials: [mat('choc', 'ק"ג', 47.2, 2, 0, { מחיר_כולל_מעמ: true }), mat('box', 'יחידה', 5, 100)] });
    expect(f.ordersCost).toBe(120);
  });
  it('lists what cannot be priced instead of guessing', () => {
    const f = run({
      demands: [order('sale_product:cake', 10), order(null, 2), order('sale_product:new', 3)],
      finishedStock: new Map([['sale_product:cake', -10], ['sale_product:new', -3]]),
      materials: [mat('choc', 'גרם', 40, 0), mat('box', 'יחידה', null, 0)],
    });
    expect(f.ordersCost).toBe(0);
    expect(f.unpriced.map(u => u.name).sort()).toEqual(['box', 'choc']);
    expect(f.noCost.map(x => x.qty)).toEqual([2, 3]);
  });
  it('manual costs and packages without flavours are an estimate', () => {
    const f = run({
      demands: [order('sale_product:manual', 2)], unspecifiedPetitFours: { before: 5, target: 10 }, finishedStock: new Map([['sale_product:manual', -2]]),
      bills: new Map<string, Bill>([['sale_product:manual', { lines: [], lump: 7 }], ['petit_four:a', { lump: 1, lines: [] }], ['petit_four:b', { lump: 0, lines: [{ materialId: 'choc', qty: 75, unit: 'גרם' }] }]]),
    });
    expect(f.estimated).toBe(34); // 2×7 + 10 × average(1, 3)
    expect(f.ordersCost).toBe(34);
  });
});

describe('cost of the ordered products, stock ignored', () => {
  const cost = (over: Partial<Parameters<typeof costOfOrders>[0]>) => costOfOrders({
    items: [], unspecifiedPetitFours: 0, bills: new Map([['sale_product:cake', cake]]), materials: [mat('choc', 'ק"ג', 40, 999), mat('box', 'יחידה', 5, 999)], ...over,
  });
  it('full materials of every unit, even with plenty in stock', () => {
    const c = cost({ items: [{ key: 'sale_product:cake', name: 'עוגה', qty: 10 }, { key: 'sale_product:cake', name: 'עוגה', qty: 2 }] });
    expect(c.rows).toEqual([{ name: 'עוגה', qty: 12, unitCost: 25, cost: 300 }]);
    expect(c.total).toBe(300);
  });
  it('estimates packages without flavours and lists what has no cost', () => {
    const c = cost({
      items: [{ key: null, name: 'ידני', qty: 1 }], unspecifiedPetitFours: 10,
      bills: new Map<string, Bill>([['petit_four:a', { lump: 1, lines: [] }], ['petit_four:b', { lump: 3, lines: [] }]]),
    });
    expect(c.total).toBe(20);
    expect(c.noCost).toEqual([{ name: 'ידני', qty: 1 }]);
  });
  it('leaves out and reports materials that cannot be priced', () => {
    const c = cost({ items: [{ key: 'sale_product:cake', name: 'עוגה', qty: 2 }], materials: [mat('choc', 'גרם', 40, 0), mat('box', 'יחידה', 5, 0)] });
    expect(c.total).toBe(10);
    expect(c.unpriced.map(u => u.name)).toEqual(['choc']);
  });
});

it('bill of a cost row covers layers, direct materials and manual amounts', () => {
  const r = (id: string, y: number, lines: [string, number][], extra: Partial<CostRecipe> = {}): CostRecipe => ({
    id, שם_מתכון: id, כמות_תוצר: y, יחידת_תפוקה: null, production_target_type: null, production_target_id: null,
    רכיבי_מתכון: lines.map(([m, q]) => ({ חומר_גלם_id: m, כמות_נדרשת: q, יחידת_מידה: 'גרם' })), ...extra,
  });
  const recipes = new Map([r('layer', 1, [['choc', 100]]), r('cake', 10, [['nuts', 50]], { שכבות: [{ שכבה_id: 'layer', כמות_אצוות: 2 }] })].map(x => [x.id, x]));
  const row = { מתכון_id: 'cake', מתכונים: [{ מתכון_id: 'cake', יחידות: 10 }], חומרים: [{ חומר_גלם_id: 'box', כמות: 1, יחידת_מידה: 'יחידה' }], חומרים_לפי_מתכון: true, עלות_חומרים_ידנית: 99 } as unknown as CostRow;
  expect(rowBill(row, recipes, new Map())).toEqual({ lump: 0, lines: [
    { materialId: 'nuts', qty: 5, unit: 'גרם' }, { materialId: 'choc', qty: 20, unit: 'גרם' }, { materialId: 'box', qty: 1, unit: 'יחידה' },
  ] });
  expect(rowBill({ ...row, חומרים_לפי_מתכון: false, חומרים: [] }, recipes, new Map())).toEqual({ lump: 99, lines: [] });
  expect(rowBill({ ...row, חומרים_לפי_מתכון: false, חומרים: [], עלות_חומרים_ידנית: null }, recipes, new Map())).toBeNull();
});

describe('usual monthly expenses', () => {
  const months: PastMonth[] = [
    { key: '2026-08', cogs: 20000, other: { משכורות: 15000, שכירות: 5000 }, total: 40000, spent: 40000 },
    { key: '2026-09', cogs: 10000, other: { משכורות: 13000, זיכוי: -900 }, total: 9000, spent: 30000 },
    { key: '2026-10', cogs: 0, other: {}, total: 0, spent: 0 },
    { key: '2026-11', cogs: 300, other: { שכירות: 5000 }, total: 7000, spent: 7000 },
  ];
  it('leaves out months whose bookkeeping is missing', () => {
    expect(defaultMonths(months)).toEqual(['2026-08', '2026-09']);
    expect(defaultMonths([])).toEqual([]);
  });
  it('averages per category over the chosen months, credits aside', () => {
    expect(averageMonths(months, new Set(['2026-08', '2026-09']))).toEqual({
      cogs: 15000, other: [{ name: 'משכורות', amount: 14000 }, { name: 'שכירות', amount: 2500 }], otherTotal: 16500,
    });
    expect(averageMonths(months, new Set()).otherTotal).toBe(0);
  });
  it('month arithmetic crosses the year', () => {
    expect([shiftMonth('2026-12', 1), shiftMonth('2027-01', -6), shiftMonth('2026-11', 14)]).toEqual(['2027-01', '2026-07', '2028-01']);
  });
});
