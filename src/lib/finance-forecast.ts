// Expense forecast for a coming month (צפי הוצאות) — pure, client-safe.
//
//   forecast = raw materials to buy + the other monthly expenses
//
// Raw materials: what the open orders of the month still need to have made
// (finished stock first, then recipes), less the raw materials in stock, at
// today's prices. Orders due before the month use up stock first. On top of it,
// bringing materials back to their minimum (סף מלאי נמוך).
//
// Other expenses: the monthly average per category over recent months. A month
// whose bookkeeping clearly isn't in yet is left out by default.
//
// The other way to look at materials (costOfOrders): what the materials in the
// ordered products cost, whatever is in stock — nothing about purchasing.
//
// Everything is before VAT, like the rest of /finance.
import { round2 } from '@/lib/finance';
import {
  isSuspiciousPrice, netUnitPrice, rowRecipeParts, unitFactor,
  type CostRawMaterial, type CostRecipe, type CostRow,
} from '@/lib/product-costs';

// ── What one unit of a product is made of ─────────────────────────────────
export interface BillLine { materialId: string; qty: number; unit: string }
/** Raw materials of one unit, plus a manual ₪ amount when that's all there is. */
export interface Bill { lines: BillLine[]; lump: number }

/** Bill of a /costs row; null when the row has nothing to go by. */
export function rowBill(row: CostRow, recipesById: Map<string, CostRecipe>, rawById: Map<string, CostRawMaterial>): Bill | null {
  const parts = row.חומרים_לפי_מתכון ? rowRecipeParts(row, recipesById, rawById) : [];
  const lines: BillLine[] = [
    ...parts.flatMap(p => p.recipe.רכיבי_מתכון.map(i => ({ materialId: i.חומר_גלם_id, qty: Number(i.כמות_נדרשת) / p.units, unit: i.יחידת_מידה }))),
    ...(row.חומרים ?? []).map(m => ({ materialId: m.חומר_גלם_id, qty: Number(m.כמות) || 0, unit: m.יחידת_מידה })),
  ];
  const lump = parts.length ? 0 : Number(row.עלות_חומרים_ידנית) || 0;
  return lines.length || lump ? { lines, lump } : null;
}

const NO_PRICE = 'אין מחיר';
const SUSPICIOUS = 'מחיר חשוד (מחיר לק״ג על יחידה של גרם)';

// ── Raw materials to buy ──────────────────────────────────────────────────
export type Period = 'before' | 'target';

export interface Demand {
  /** `sale_product:<id>` / `petit_four:<id>`, or null for an item that isn't in the catalog. */
  key: string | null;
  name: string;
  qty: number;
  period: Period;
  /** The order was already taken off the finished stock (every order but סאטמר). */
  deducted: boolean;
}

export interface MaterialRow {
  id: string;
  name: string;
  unit: string;
  /** Needed for the month's orders. */
  needed: number;
  /** In stock and still free when the month starts. */
  available: number;
  /** To buy for the orders, and to get back to the minimum. */
  buy: number;
  topUp: number;
  price: number;
  cost: number;
  topUpCost: number;
}

export interface MaterialsForecast {
  rows: MaterialRow[];
  /** Cost of buying what the orders lack. */
  ordersCost: number;
  /** Cost of getting back to the minimum stock. */
  topUpCost: number;
  /** Manual cost amounts and packages without chosen petit-fours — included in ordersCost. */
  estimated: number;
  /** Ordered items with no recipe and no cost — not in the forecast. */
  noCost: { name: string; qty: number }[];
  /** Materials that are needed but can't be priced, with the reason. */
  unpriced: { name: string; reason: string }[];
}

export type StockedMaterial = CostRawMaterial & { stock: number; min: number };

/**
 * Units that still have to be made, per period. Finished stock already has the
 * deducted orders taken off, so stock −3 means three are missing. A stock that
 * has been negative for long never adds more than what is actually on order.
 */
export function unitsToMake(before: number, target: number, undeducted: number, stock: number): Record<Period, number> {
  const missing = Math.min(before + target, Math.max(0, undeducted - stock));
  const first = Math.min(before, missing);
  return { before: first, target: missing - first };
}

export function forecastMaterials(input: {
  demands: Demand[];
  /** Petit-fours in packages with no flavours chosen. */
  unspecifiedPetitFours: Record<Period, number>;
  finishedStock: Map<string, number>;
  bills: Map<string, Bill>;
  materials: StockedMaterial[];
}): MaterialsForecast {
  const { demands, unspecifiedPetitFours, finishedStock, bills, materials } = input;
  const byId = new Map(materials.map(m => [m.id, m]));
  const need: Record<Period, Map<string, number>> = { before: new Map(), target: new Map() };
  const unpriced = new Map<string, string>();
  const noCost = new Map<string, { name: string; qty: number }>();
  let estimated = 0;

  // ₪ of materials in one unit, for packages where only an average is possible.
  const billCost = (b: Bill) => b.lump + b.lines.reduce((s, l) => {
    const m = byId.get(l.materialId);
    const f = m ? unitFactor(l.unit, m.יחידת_מידה) : null;
    return s + (m && f != null && !isSuspiciousPrice(m) ? l.qty * f * (netUnitPrice(m) ?? 0) : 0);
  }, 0);

  const items = new Map<string, { name: string; before: number; target: number; undeducted: number }>();
  for (const d of demands) {
    const id = d.key ?? `name:${d.name}`;
    const it = items.get(id) ?? { name: d.name, before: 0, target: 0, undeducted: 0 };
    it[d.period] += d.qty;
    if (!d.deducted) it.undeducted += d.qty;
    items.set(id, it);
  }
  for (const [key, it] of items) {
    const make = unitsToMake(it.before, it.target, it.undeducted, finishedStock.get(key) ?? (key.startsWith('name:') ? -(it.before + it.target) : 0));
    const bill = bills.get(key);
    if (!bill) {
      if (make.target > 0) noCost.set(key, { name: it.name, qty: make.target });
      continue;
    }
    estimated += bill.lump * make.target;
    for (const l of bill.lines) {
      const m = byId.get(l.materialId);
      const f = m ? unitFactor(l.unit, m.יחידת_מידה) : null;
      if (!m || f == null) {
        if (make.target > 0) unpriced.set(m?.שם_חומר_גלם ?? 'חומר גלם שנמחק', m ? `יחידות לא תואמות (${l.unit} במתכון, ${m.יחידת_מידה} במלאי)` : 'חומר הגלם נמחק');
        continue;
      }
      for (const p of ['before', 'target'] as const) {
        if (make[p] > 0) need[p].set(m.id, (need[p].get(m.id) ?? 0) + l.qty * f * make[p]);
      }
    }
  }

  if (unspecifiedPetitFours.target > 0) {
    const costs = [...bills].filter(([k]) => k.startsWith('petit_four:')).map(([, b]) => billCost(b)).filter(c => c > 0);
    if (costs.length) estimated += unspecifiedPetitFours.target * costs.reduce((a, b) => a + b, 0) / costs.length;
    else noCost.set('petit', { name: 'פטיפורים במארזים בלי בחירת סוגים', qty: unspecifiedPetitFours.target });
  }

  const rows: MaterialRow[] = [];
  for (const m of materials) {
    const needed = need.target.get(m.id) ?? 0;
    const available = Math.max(0, m.stock - (need.before.get(m.id) ?? 0));
    const buy = Math.max(0, needed - available);
    const topUp = m.min > 0 ? Math.max(0, m.min - (available - needed + buy)) : 0;
    if (!(needed > 0) && !(topUp > 0)) continue;
    const price = netUnitPrice(m);
    const bad = !(Number(price) > 0) ? NO_PRICE : isSuspiciousPrice(m) ? SUSPICIOUS : null;
    if (bad && buy + topUp > 0) unpriced.set(m.שם_חומר_גלם, bad);
    const p = bad ? 0 : Number(price);
    rows.push({
      id: m.id, name: m.שם_חומר_גלם, unit: m.יחידת_מידה, needed, available, buy, topUp, price: p,
      cost: round2(buy * p), topUpCost: round2(topUp * p),
    });
  }
  rows.sort((a, b) => (b.cost + b.topUpCost) - (a.cost + a.topUpCost) || a.name.localeCompare(b.name, 'he'));

  return {
    rows,
    ordersCost: round2(rows.reduce((s, r) => s + r.cost, 0) + estimated),
    topUpCost: round2(rows.reduce((s, r) => s + r.topUpCost, 0)),
    estimated: round2(estimated),
    noCost: [...noCost.values()],
    unpriced: [...unpriced].map(([name, reason]) => ({ name, reason })),
  };
}

// ── Materials cost of the ordered products, stock ignored ─────────────────
export interface OrderedProductRow {
  name: string;
  qty: number;
  /** Materials in one unit, before VAT. */
  unitCost: number;
  cost: number;
}

export interface OrdersCost {
  rows: OrderedProductRow[];
  total: number;
  noCost: { name: string; qty: number }[];
  unpriced: { name: string; reason: string }[];
}

export function costOfOrders(input: {
  /** Every ordered item of the month, made or not. */
  items: { key: string | null; name: string; qty: number }[];
  unspecifiedPetitFours: number;
  bills: Map<string, Bill>;
  materials: CostRawMaterial[];
}): OrdersCost {
  const byId = new Map(input.materials.map(m => [m.id, m]));
  const unpriced = new Map<string, string>();
  const noCost: { name: string; qty: number }[] = [];
  const rows: OrderedProductRow[] = [];

  /** ₪ of materials in one unit; `report` lists the ones that can't be priced. */
  const unitCost = (b: Bill, report: boolean) => b.lump + b.lines.reduce((s, l) => {
    const m = byId.get(l.materialId);
    const f = m ? unitFactor(l.unit, m.יחידת_מידה) : null;
    const price = m ? netUnitPrice(m) : null;
    const issue = !m ? 'חומר הגלם נמחק'
      : f == null ? `יחידות לא תואמות (${l.unit} במתכון, ${m.יחידת_מידה} במלאי)`
        : !(Number(price) > 0) ? NO_PRICE : isSuspiciousPrice(m) ? SUSPICIOUS : null;
    if (issue && report) unpriced.set(m?.שם_חומר_גלם ?? 'חומר גלם שנמחק', issue);
    return issue ? s : s + l.qty * f! * Number(price);
  }, 0);

  const grouped = new Map<string, { key: string | null; name: string; qty: number }>();
  for (const i of input.items) {
    const id = i.key ?? `name:${i.name}`;
    const g = grouped.get(id);
    if (g) g.qty += i.qty; else grouped.set(id, { ...i });
  }
  const add = (name: string, qty: number, unit: number) => rows.push({ name, qty, unitCost: unit, cost: round2(qty * unit) });
  for (const g of grouped.values()) {
    const bill = g.key ? input.bills.get(g.key) : undefined;
    if (bill) add(g.name, g.qty, unitCost(bill, true));
    else noCost.push({ name: g.name, qty: g.qty });
  }
  if (input.unspecifiedPetitFours > 0) {
    const name = 'פטיפורים במארזים בלי בחירת סוגים';
    const costs = [...input.bills].filter(([k]) => k.startsWith('petit_four:')).map(([, b]) => unitCost(b, false)).filter(c => c > 0);
    if (costs.length) add(`${name} (הערכה)`, input.unspecifiedPetitFours, costs.reduce((a, b) => a + b, 0) / costs.length);
    else noCost.push({ name, qty: input.unspecifiedPetitFours });
  }
  rows.sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'he'));
  return { rows, total: round2(rows.reduce((s, r) => s + r.cost, 0)), noCost, unpriced: [...unpriced].map(([name, reason]) => ({ name, reason })) };
}

// ── The other monthly expenses ────────────────────────────────────────────
export interface PastMonth {
  key: string;
  /** Regular business expenses, split into cost of sales and per-category others. */
  cogs: number;
  other: Record<string, number>;
  total: number;
  /** Total without credits — a large refund doesn't mean the month is missing. */
  spent: number;
}

const HALF = 0.5;
/** Months to average by default: those with at least half the median month's expenses. */
export function defaultMonths(months: PastMonth[]): string[] {
  const totals = months.map(m => m.spent).filter(t => t > 0).sort((a, b) => a - b);
  if (!totals.length) return [];
  const mid = Math.floor(totals.length / 2);
  const median = totals.length % 2 ? totals[mid] : (totals[mid - 1] + totals[mid]) / 2;
  return months.filter(m => m.spent > 0 && m.spent >= median * HALF).map(m => m.key);
}

export interface Averages { cogs: number; other: { name: string; amount: number }[]; otherTotal: number }

/** Monthly average per category over the chosen months. A category that nets to a credit isn't a coming expense. */
export function averageMonths(months: PastMonth[], chosen: ReadonlySet<string>): Averages {
  const used = months.filter(m => chosen.has(m.key));
  if (!used.length) return { cogs: 0, other: [], otherTotal: 0 };
  const names = new Set(used.flatMap(m => Object.keys(m.other)));
  const other = [...names]
    .map(name => ({ name, amount: round2(used.reduce((s, m) => s + (m.other[name] ?? 0), 0) / used.length) }))
    .filter(o => o.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  return {
    cogs: round2(Math.max(0, used.reduce((s, m) => s + m.cogs, 0) / used.length)),
    other,
    otherTotal: round2(other.reduce((s, o) => s + o.amount, 0)),
  };
}

/** 'YYYY-MM' moved by n months. */
export function shiftMonth(key: string, n: number): string {
  const [y, m] = key.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/** GET /api/finance/forecast response. */
export interface ForecastData {
  month: string;
  /** target / before: orders still to be made; all: every active order of the month. */
  orders: { target: number; before: number; all: number };
  materials: MaterialsForecast;
  byCost: OrdersCost;
  past: PastMonth[];
}
