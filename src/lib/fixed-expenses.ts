// The owner's list of fixed monthly expenses (הוצאות קבועות), used by the
// expense forecast. Kept as one JSON value in system_config, so it needs no
// migration; read and written only through admin routes (it holds salaries).
import { z } from 'zod';
import { round2 } from '@/lib/finance';

export const FIXED_EXPENSES_KEY = 'fixed_expenses';

const text = (max: number) => z.string().trim().max(max, 'הטקסט ארוך מדי');
export const fixedExpensesSchema = z.array(z.object({
  name: text(100).min(1, 'חסר שם להוצאה'),
  /** Heading the row is shown under; empty = no heading. */
  group: text(100).default(''),
  /** ₪ per month; null = not known yet, shown as missing. */
  amount: z.number({ invalid_type_error: 'סכום לא תקין' }).finite('סכום לא תקין').min(0, 'סכום לא יכול להיות שלילי').max(10_000_000, 'הסכום גדול מדי').transform(round2).nullable(),
  /** false = kept in the list but not counted. */
  active: z.boolean().default(true),
})).max(200, 'אפשר עד 200 הוצאות קבועות');

export type FixedExpense = z.output<typeof fixedExpensesSchema>[number];

/** The stored value → list; null when it's there but can't be read (never treat that as an empty list). */
export function parseFixedExpenses(value: string | null | undefined): FixedExpense[] | null {
  if (!value) return [];
  try {
    const parsed = fixedExpensesSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const fixedTotal = (list: FixedExpense[]) =>
  round2(list.reduce((s, e) => s + (e.active ? e.amount ?? 0 : 0), 0));

/** Rows by heading, in the order the headings first appear; rows without one come first. */
export function groupFixed(list: FixedExpense[]): { group: string; items: FixedExpense[] }[] {
  const groups = new Map<string, FixedExpense[]>([['', []]]);
  for (const e of list) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  return [...groups].filter(([, items]) => items.length).map(([group, items]) => ({ group, items }));
}
