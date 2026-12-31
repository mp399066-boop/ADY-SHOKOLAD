export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { MANUAL_INCOME_COLUMNS } from '@/lib/finance-income-schema';
import { manualIncomeToFinanceOrder, type ManualIncome } from '@/lib/finance-manual-income';
import { FIXED_EXPENSES_KEY, isCreditMethod, parseFixedExpenses } from '@/lib/fixed-expenses';
import { fetchAllPages } from '@/lib/supabase/fetch-all';
import {
  expenseNet, isBusinessExpense, isCountableOrder, isLongTermExpense, round2, toFinanceOrder, todayJerusalem,
  type Expense, type FinanceOrderSource,
} from '@/lib/finance';
import { EXPENSE_CLASSES, buildAssignmentMap, businessIncome, classifyExpense, type AssignmentKind, type ExpenseAssignment, type ExpenseClass } from '@/lib/finance-dashboard';
import {
  costOfOrders, forecastMaterials, rowBill, shiftMonth, type Bill, type Demand, type ForecastData, type PastMonth, type Period, type StockedMaterial,
} from '@/lib/finance-forecast';
import { COST_COLUMNS, normalizeCostRow } from '@/lib/product-costs-schema';
import { loadCostMaterialLinks, loadCostRawMaterials, loadCostRecipeLinks, loadCostRecipes } from '@/lib/product-costs-server';
import { isMissingTable } from '@/lib/finance-expense-schema';
import { withLayers, type CostRow } from '@/lib/product-costs';
import { normalizeName } from '@/lib/order-profit';

// GET /api/finance/forecast?month=YYYY-MM → expected expenses of a coming month
// (default: next month). Read-only; the calculation is in lib/finance-forecast.

const ROUTE = 'finance/forecast';
/** Orders that still have to be made; ready / sent ones already used their materials. */
const OPEN_STATUSES = ['חדשה', 'בהכנה'];
/** Made already — they count for the cost of the month's orders, not for purchasing. */
const MADE_STATUSES = ['מוכנה למשלוח', 'נשלחה', 'הושלמה בהצלחה'];
const PAST_MONTHS = 6;
const MAX_AHEAD = 6;
/** Full months of card sales averaged for the clearing fees. */
const CREDIT_MONTHS = 3;
const FINANCE_ORDER_COLUMNS =
  'id, מספר_הזמנה, תאריך_הזמנה, תאריך_אספקה, סטטוס_הזמנה, סטטוס_תשלום, סוג_הזמנה, אופן_תשלום, סך_הכל_לתשלום, דמי_משלוח, לקוח_id, לקוחות(שם_פרטי, שם_משפחה, סוג_לקוח, פטור_ממעמ)';

export async function GET(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();
  const today = todayJerusalem();
  const thisMonth = today.slice(0, 7);
  const month = new URL(req.url).searchParams.get('month') ?? shiftMonth(thisMonth, 1);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month <= thisMonth || month > shiftMonth(thisMonth, MAX_AHEAD)) {
    return NextResponse.json({ error: 'אפשר לחשב צפי לחודשים הקרובים בלבד' }, { status: 400 });
  }
  const supabase = createAdminClient();
  const firstPast = shiftMonth(thisMonth, -PAST_MONTHS);
  const firstCredit = shiftMonth(thisMonth, -CREDIT_MONTHS);

  type Selection = { פטיפור_id: string | null; כמות: unknown; סוגי_פטיפורים: { שם_פטיפור: string } | null };
  type Line = {
    סוג_שורה: string; מוצר_id: string | null; גודל_מארז: unknown; כמות: unknown; שם_פריט_מותאם: string | null;
    מוצרים_למכירה: { שם_מוצר: string } | null; בחירת_פטיפורים_בהזמנה: Selection[] | null;
  };
  type Order = { id: string; תאריך_אספקה: string; סוג_הזמנה: string | null; סטטוס_הזמנה: string; מוצרים_בהזמנה: Line[] | null };
  type Paged<T> = PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>;

  const [ordersRes, productsRes, petitRes, stockRes, recipesRes, rawRes, linksRes, matLinksRes, costRes, expensesRes, classesRes, fixedRes, paidRes, manualRes, incomeBoxRes] = await Promise.all([
    fetchAllPages<Order>((a, b) => supabase.from('הזמנות').select(`
        id, תאריך_אספקה, סוג_הזמנה, סטטוס_הזמנה,
        מוצרים_בהזמנה(סוג_שורה, מוצר_id, גודל_מארז, כמות, שם_פריט_מותאם, מוצרים_למכירה(שם_מוצר),
          בחירת_פטיפורים_בהזמנה(פטיפור_id, כמות, סוגי_פטיפורים(שם_פטיפור)))`)
      .in('סטטוס_הזמנה', [...OPEN_STATUSES, ...MADE_STATUSES]).gte('תאריך_אספקה', today).lt('תאריך_אספקה', `${shiftMonth(month, 1)}-01`)
      .order('id').range(a, b) as unknown as Paged<Order>),
    fetchAllPages<{ id: string; שם_מוצר: string; כמות_במלאי: unknown }>((a, b) => supabase.from('מוצרים_למכירה').select('id, שם_מוצר, כמות_במלאי').order('id').range(a, b) as unknown as Paged<{ id: string; שם_מוצר: string; כמות_במלאי: unknown }>),
    supabase.from('סוגי_פטיפורים').select('id, כמות_במלאי'),
    fetchAllPages<{ id: string; כמות_במלאי: unknown; סף_מלאי_נמוך: unknown }>((a, b) => supabase.from('מלאי_חומרי_גלם').select('id, כמות_במלאי, סף_מלאי_נמוך').order('id').range(a, b) as unknown as Paged<{ id: string; כמות_במלאי: unknown; סף_מלאי_נמוך: unknown }>),
    loadCostRecipes(supabase),
    loadCostRawMaterials(supabase),
    loadCostRecipeLinks(supabase),
    loadCostMaterialLinks(supabase),
    supabase.from('עלויות_מוצרים').select(COST_COLUMNS).order('סדר').order('שם'),
    fetchAllPages<Expense>((a, b) => supabase.from('הוצאות').select('id, תאריך, שם_ספק, קטגוריה, סכום, מעמ, קופה, השקעה_לטווח_ארוך')
      .gte('תאריך', `${firstPast}-01`).lt('תאריך', `${thisMonth}-01`).order('id').range(a, b) as unknown as Paged<Expense>),
    fetchAllPages<{ key: string; value: string | null }>((a, b) => supabase.from('system_config').select('key, value').like('key', 'expense_class:%').order('key').range(a, b)),
    supabase.from('system_config').select('value').eq('key', FIXED_EXPENSES_KEY).maybeSingle(),
    fetchAllPages<FinanceOrderSource>((a, b) => supabase.from('הזמנות').select(FINANCE_ORDER_COLUMNS)
      .eq('סטטוס_תשלום', 'שולם').gte('תאריך_הזמנה', `${firstCredit}-01`).lt('תאריך_הזמנה', `${thisMonth}-01`).order('id').range(a, b) as unknown as Paged<FinanceOrderSource>),
    fetchAllPages<ManualIncome>((a, b) => supabase.from('הכנסות_ידניות').select(MANUAL_INCOME_COLUMNS)
      .gte('תאריך', `${firstCredit}-01`).lt('תאריך', `${thisMonth}-01`).order('id').range(a, b) as unknown as Paged<ManualIncome>),
    fetchAllPages<{ key: string; value: string | null }>((a, b) => supabase.from('system_config').select('key, value').like('key', 'income_box:%').order('key').range(a, b)),
  ]);
  const error = ordersRes.error || productsRes.error || petitRes.error || stockRes.error || recipesRes.error || rawRes.error
    || linksRes.error || matLinksRes.error || (costRes.error && !isMissingTable(costRes.error) ? costRes.error : null) || expensesRes.error || classesRes.error || fixedRes.error
    || paidRes.error || (manualRes.error && !isMissingTable(manualRes.error) ? manualRes.error : null) || incomeBoxRes.error;
  if (error) return dbErrorResponse(error, ROUTE);
  const fixed = parseFixedExpenses(fixedRes.data?.value);
  if (!fixed) {
    console.error(`[${ROUTE}] stored fixed expenses can't be read`);
    return NextResponse.json({ error: 'רשימת ההוצאות הקבועות לא נקראת — פנו לתמיכה' }, { status: 500 });
  }

  // ── What each product is made of: its /costs row, else a recipe linked to it ──
  const recipesById = new Map(recipesRes.data.map(r => [r.id, r]));
  const rawById = new Map(rawRes.data.map(m => [m.id, m]));
  const bills = new Map<string, Bill>();
  for (const raw of (costRes.data ?? []) as unknown as Record<string, unknown>[]) {
    const row = { ...normalizeCostRow(raw), מתכונים: linksRes.byRow.get(raw.id as string) ?? [], חומרים: matLinksRes.byRow.get(raw.id as string) ?? [] } as unknown as CostRow;
    const key = row.סוג_יעד && row.יעד_id ? `${row.סוג_יעד}:${row.יעד_id}` : null;
    if (!key || bills.has(key)) continue; // first row wins, like /profit
    const bill = rowBill(row, recipesById, rawById);
    if (bill) bills.set(key, bill);
  }
  // Recipes with layers first: that's the product's full recipe.
  for (const r of [...recipesRes.data].sort((a, b) => Number(!!b.שכבות?.length) - Number(!!a.שכבות?.length))) {
    const key = r.production_target_id ? `${r.production_target_type}:${r.production_target_id}` : null;
    const full = withLayers(r, recipesById);
    if (!key || bills.has(key) || !full.רכיבי_מתכון.length) continue;
    bills.set(key, { lump: 0, lines: full.רכיבי_מתכון.map(i => ({ materialId: i.חומר_גלם_id, qty: i.כמות_נדרשת / full.כמות_תוצר, unit: i.יחידת_מידה })) });
  }

  // ── Orders → demand ──
  const finishedStock = new Map<string, number>([
    ...productsRes.data.map(p => [`sale_product:${p.id}`, Number(p.כמות_במלאי) || 0] as const),
    ...((petitRes.data ?? []) as unknown as { id: string; כמות_במלאי: unknown }[]).map(p => [`petit_four:${p.id}`, Number(p.כמות_במלאי) || 0] as const),
  ]);
  // Free-text lines typed with the exact name of one product count as that product.
  const idsByName = new Map<string, string[]>();
  for (const p of productsRes.data) idsByName.set(normalizeName(p.שם_מוצר), [...(idsByName.get(normalizeName(p.שם_מוצר)) ?? []), p.id]);

  const demands: Demand[] = [];
  const unspecifiedPetitFours: Record<Period, number> = { before: 0, target: 0 };
  const counts = { target: 0, before: 0, all: 0 };
  // The same lines for the cost of the month's orders, whatever their status.
  const ordered: { key: string | null; name: string; qty: number }[] = [];
  let orderedUnspecified = 0;
  for (const o of ordersRes.data) {
    const period: Period = o.תאריך_אספקה.slice(0, 7) === month ? 'target' : 'before';
    const open = OPEN_STATUSES.includes(o.סטטוס_הזמנה);
    const inMonth = period === 'target';
    if (!open && !inMonth) continue;
    if (open) counts[period]++;
    if (inMonth) counts.all++;
    const add = (d: Demand) => {
      if (open) demands.push(d);
      if (inMonth) ordered.push(d);
    };
    const stocked = o.סוג_הזמנה !== 'סאטמר';
    for (const l of o.מוצרים_בהזמנה ?? []) {
      const qty = Number(l.כמות) || 0;
      if (qty <= 0 || l.סוג_שורה === 'תוספת_תשלום') continue;
      if (l.סוג_שורה === 'מארז') {
        const chosen = (l.בחירת_פטיפורים_בהזמנה ?? []).filter(s => s.פטיפור_id && Number(s.כמות) > 0);
        for (const s of chosen) add({ key: `petit_four:${s.פטיפור_id}`, name: s.סוגי_פטיפורים?.שם_פטיפור ?? 'פטיפור', qty: Number(s.כמות) * qty, period, deducted: stocked });
        const left = (Number(l.גודל_מארז) || 0) - chosen.reduce((s, x) => s + Number(x.כמות), 0);
        if (left > 0 && open) unspecifiedPetitFours[period] += left * qty;
        if (left > 0 && inMonth) orderedUnspecified += left * qty;
        continue;
      }
      const name = l.מוצרים_למכירה?.שם_מוצר ?? normalizeName(l.שם_פריט_מותאם) ?? '';
      const byName = l.מוצר_id ? [] : idsByName.get(normalizeName(name)) ?? [];
      const id = l.מוצר_id ?? (byName.length === 1 ? byName[0] : null);
      // Only catalog lines (סוג שורה "מוצר") are taken off the finished stock.
      add({ key: id ? `sale_product:${id}` : null, name: name || 'פריט ללא שם', qty, period, deducted: stocked && l.סוג_שורה === 'מוצר' && !!l.מוצר_id });
    }
  }
  const stockById = new Map(stockRes.data.map(m => [m.id, m]));
  const materials: StockedMaterial[] = rawRes.data.map(m => ({
    ...m, stock: Number(stockById.get(m.id)?.כמות_במלאי) || 0, min: Number(stockById.get(m.id)?.סף_מלאי_נמוך) || 0,
  }));

  // ── Past months ──
  const PREFIX = 'expense_class:';
  const assignments = classesRes.data.flatMap((r): ExpenseAssignment[] => {
    const rest = r.key.slice(PREFIX.length);
    const sep = rest.indexOf(':');
    const cls = r.value as ExpenseClass;
    return EXPENSE_CLASSES.includes(cls) ? [{ kind: rest.slice(0, sep) as AssignmentKind, name: rest.slice(sep + 1), cls }] : [];
  });
  const map = buildAssignmentMap(assignments);
  const past: PastMonth[] = Array.from({ length: PAST_MONTHS }, (_, i) => ({ key: shiftMonth(firstPast, i), cogs: 0, spent: 0 }));
  const pastByKey = new Map(past.map(p => [p.key, p]));
  for (const e of expensesRes.data) {
    const p = pastByKey.get(e.תאריך.slice(0, 7));
    if (!p || !isBusinessExpense(e) || isLongTermExpense(e)) continue;
    const net = expenseNet(e);
    if (net > 0) p.spent = round2(p.spent + net);
    if (classifyExpense(e, map).cls === 'cogs') p.cogs = round2(p.cogs + net);
  }

  // ── Card sales, business only (no courses / home, no barter) ──
  const manual = (manualRes.data ?? []).map(x => ({ ...x, סכום: Number(x.סכום) || 0, מעמ: Number(x.מעמ) || 0, שולם: x.שולם !== false }));
  const incomeBoxes = incomeBoxRes.data.map(r => ({ name: r.key.slice('income_box:'.length), outside: r.value === 'outside' }));
  const paid = businessIncome([...paidRes.data.filter(isCountableOrder).map(toFinanceOrder), ...manual.map(manualIncomeToFinanceOrder)], manual, incomeBoxes)
    .filter(o => o.paid && !o.barter && isCreditMethod(o.paymentMethod));
  const creditMonths = Array.from({ length: CREDIT_MONTHS }, (_, i) => shiftMonth(firstCredit, i)).map(key => ({
    key, amount: round2(paid.filter(o => o.orderDate?.slice(0, 7) === key).reduce((s, o) => s + o.grossTotal, 0)),
  }));
  const credit = { months: creditMonths, average: round2(creditMonths.reduce((s, x) => s + x.amount, 0) / CREDIT_MONTHS) };

  const body: ForecastData = {
    month, orders: counts, past, fixed, credit,
    materials: forecastMaterials({ demands, unspecifiedPetitFours, finishedStock, bills, materials }),
    byCost: costOfOrders({ items: ordered, unspecifiedPetitFours: orderedUnspecified, bills, materials }),
  };
  return NextResponse.json(body);
}
