// Finance dashboard (דשבורד פיננסים) — pure, client-safe.
//
// Every business expense belongs to one class (שיוך): cost of sales, operating,
// national insurance, income tax or loan repayments. The owner sets it once per
// expense category, with an optional exception per supplier; from then on every
// expense — any month, any import — is counted by that assignment.
//
//   gross profit     = revenue − cost of sales
//   operating profit = gross profit − operating
//   net profit       = operating profit − national insurance − income tax − loans
//
// Revenue, long-term investments and expense boxes follow the same rules as
// buildPnl, so the net profit here always equals the רווח והפסד tab.
import {
  averageBasis, averageOf, buildPnl, expenseNet, expenseSupplierName, isBusinessExpense, isLongTermExpense, round2,
  todayJerusalem, type AverageBasis, type DateBasis, type Expense, type FinanceOrder,
} from '@/lib/finance';
import { MANUAL_INCOME_PREFIX, type ManualIncome } from '@/lib/finance-manual-income';

export const EXPENSE_CLASSES = ['cogs', 'operating', 'national_insurance', 'income_tax', 'loans'] as const;
export type ExpenseClass = typeof EXPENSE_CLASSES[number];
export const EXPENSE_CLASS_LABEL: Record<ExpenseClass, string> = {
  cogs: 'עלויות מכר',
  operating: 'עלויות תפעול',
  national_insurance: 'ביטוח לאומי',
  income_tax: 'מס הכנסה',
  loans: 'החזרי הלוואות',
};

export const ASSIGNMENT_KINDS = ['category', 'supplier'] as const;
export type AssignmentKind = typeof ASSIGNMENT_KINDS[number];
export interface ExpenseAssignment { kind: AssignmentKind; name: string; cls: ExpenseClass }

/** Categories the dashboard needs that the original category list lacks. */
export const DASHBOARD_CATEGORIES = ['ביטוח לאומי', 'מס הכנסה', 'החזרי הלוואות'];
export const NO_SUPPLIER = 'ללא ספק';

export const cleanName = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ');
const mapKey = (kind: AssignmentKind, name: string) => `${kind}:${cleanName(name)}`;

export type AssignmentMap = ReadonlyMap<string, ExpenseClass>;
export const buildAssignmentMap = (list: ExpenseAssignment[]): AssignmentMap =>
  new Map(list.map(a => [mapKey(a.kind, a.name), a.cls]));
export const assignedClass = (map: AssignmentMap, kind: AssignmentKind, name: string) => map.get(mapKey(kind, name)) ?? null;

/** Class of a category the owner hasn't assigned yet; null = no obvious class. */
export function suggestedClass(category: string): ExpenseClass | null {
  const c = cleanName(category);
  if (c === 'ספקים וחומרי גלם') return 'cogs';
  if (c === 'ביטוח לאומי') return 'national_insurance';
  if (c === 'מס הכנסה') return 'income_tax';
  if (c === 'החזרי הלוואות') return 'loans';
  return null;
}

/** Supplier exception → category assignment → suggestion → operating. */
export function classifyExpense(e: Pick<Expense, 'קטגוריה' | 'שם_ספק'>, map: AssignmentMap): { cls: ExpenseClass; assigned: boolean } {
  const supplier = expenseSupplierName(e);
  const explicit = (supplier !== NO_SUPPLIER ? assignedClass(map, 'supplier', supplier) : null) ?? assignedClass(map, 'category', e.קטגוריה);
  if (explicit) return { cls: explicit, assigned: true };
  const guess = suggestedClass(e.קטגוריה);
  return { cls: guess ?? 'operating', assigned: guess !== null };
}

// ── Income outside the business ─────────────────────────────────────────────
// Expenses carry a box (עסק / קורסים / בית); manual income doesn't, so the owner
// marks once which income categories belong to the courses or the home. Their
// income is left out of the dashboard, like the expenses of those boxes.

export interface IncomeAssignment { name: string; outside: boolean }

/** The owner's choice; until then only a category named after courses / home is outside. */
export function isOutsideIncome(category: string, list: IncomeAssignment[]): boolean {
  const c = cleanName(category);
  return list.find(a => a.name === c)?.outside ?? (c.includes('קורס') || c === 'בית');
}

/** Splits the year's orders into business income and what is left out (before VAT). */
export function splitBusinessIncome(orders: FinanceOrder[], manual: ManualIncome[], list: IncomeAssignment[]) {
  const outsideIds = new Set(manual.filter(m => isOutsideIncome(m.קטגוריה, list)).map(m => `${MANUAL_INCOME_PREFIX}${m.id}`));
  return { business: orders.filter(o => !outsideIds.has(o.id)), outside: orders.filter(o => outsideIds.has(o.id)) };
}

export interface Figures {
  revenue: number;
  cogs: number;
  gross: number;
  operating: number;
  operatingProfit: number;
  nationalInsurance: number;
  incomeTax: number;
  loans: number;
  net: number;
}

function figures(revenue: number, by: Record<ExpenseClass, number>): Figures {
  const gross = round2(revenue - by.cogs);
  const operatingProfit = round2(gross - by.operating);
  return {
    revenue, cogs: by.cogs, gross, operating: by.operating, operatingProfit,
    nationalInsurance: by.national_insurance, incomeTax: by.income_tax, loans: by.loans,
    net: round2(operatingProfit - by.national_insurance - by.income_tax - by.loans),
  };
}

export interface BreakEven {
  /** Monthly expenses that sales must cover, cost of sales excluded. */
  fixed: number;
  /** Gross profit ÷ revenue (0–1); null without revenue. */
  margin: number | null;
  /** Monthly sales before VAT that cover everything; null when it can't be computed. */
  sales: number | null;
  /** Same, covering operating costs only (no taxes / loans). */
  operatingSales: number | null;
}

/** @param months number of months the figures span (1 for a single month). */
export function breakEven(f: Figures, months: number): BreakEven {
  const margin = f.revenue > 0 ? f.gross / f.revenue : null;
  const n = Math.max(1, months);
  const fixed = round2((f.operating + f.nationalInsurance + f.incomeTax + f.loans) / n);
  const sales = (monthly: number) => (margin !== null && margin > 0 ? round2(Math.max(0, monthly) / margin) : null);
  return { fixed, margin, sales: sales(fixed), operatingSales: sales(f.operating / n) };
}

export interface BreakdownRow { name: string; net: number; count: number }
export interface DashboardMonth extends Figures {
  key: string;
  month: string;
  hasData: boolean;
  longTerm: number;
  breakdown: Record<ExpenseClass, BreakdownRow[]>;
  /** Categories nobody assigned — counted as operating meanwhile. */
  unassigned: string[];
}
export type DashboardTotals = Omit<DashboardMonth, 'key' | 'month' | 'hasData'>;
export interface FinanceDashboard {
  months: DashboardMonth[];
  totals: DashboardTotals;
  average: AverageBasis;
  avg: Figures;
}

function classTotals(expenses: Expense[], map: AssignmentMap) {
  const by: Record<ExpenseClass, number> = { cogs: 0, operating: 0, national_insurance: 0, income_tax: 0, loans: 0 };
  const groups = new Map<string, BreakdownRow & { cls: ExpenseClass }>();
  const unassigned = new Set<string>();
  for (const e of expenses) {
    const { cls, assigned } = classifyExpense(e, map);
    const net = expenseNet(e);
    by[cls] = round2(by[cls] + net);
    if (!assigned) unassigned.add(e.קטגוריה);
    const g = groups.get(`${cls}:${e.קטגוריה}`) ?? { cls, name: e.קטגוריה, net: 0, count: 0 };
    g.net = round2(g.net + net);
    g.count++;
    groups.set(`${cls}:${e.קטגוריה}`, g);
  }
  const breakdown = Object.fromEntries(EXPENSE_CLASSES.map(c => [c,
    [...groups.values()].filter(g => g.cls === c).sort((a, b) => b.net - a.net).map(({ name, net, count }) => ({ name, net, count })),
  ])) as Record<ExpenseClass, BreakdownRow[]>;
  return { by, breakdown, unassigned: [...unassigned].sort() };
}

export function buildFinanceDashboard(
  orders: FinanceOrder[], expenses: Expense[], assignments: AssignmentMap, year: number, basis: DateBasis, today = todayJerusalem(),
): FinanceDashboard {
  const pnl = buildPnl(orders, expenses, year, basis, today);
  const regular = expenses.filter(e => isBusinessExpense(e) && !isLongTermExpense(e) && e.תאריך.startsWith(`${year}-`));
  const months = pnl.months.map((m): DashboardMonth => {
    const c = classTotals(regular.filter(e => e.תאריך.slice(0, 7) === m.key), assignments);
    return {
      ...figures(m.income, c.by), key: m.key, month: m.month, hasData: m.hasData,
      longTerm: m.longTerm, breakdown: c.breakdown, unassigned: c.unassigned,
    };
  });
  const y = classTotals(regular, assignments);
  const totals: DashboardTotals = {
    ...figures(pnl.totals.income, y.by), longTerm: pnl.totals.longTerm, breakdown: y.breakdown, unassigned: y.unassigned,
  };
  const average = averageBasis(year, months.filter(m => m.hasData).map(m => m.key), today);
  const avg = figures(averageOf(totals.revenue, average), {
    cogs: averageOf(totals.cogs, average),
    operating: averageOf(totals.operating, average),
    national_insurance: averageOf(totals.nationalInsurance, average),
    income_tax: averageOf(totals.incomeTax, average),
    loans: averageOf(totals.loans, average),
  });
  return { months, totals, average, avg };
}
