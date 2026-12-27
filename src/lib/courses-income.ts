// Courses income (הכנסות קורסים) — three hand-typed amounts per month, shown only
// in קופת קורסים. Never part of the business figures.
import { HEBREW_MONTHS, monthKey, round2, type Expense } from '@/lib/finance';

export const COURSES_METHODS = ['cash', 'credit', 'standing_order'] as const;
export type CoursesMethod = typeof COURSES_METHODS[number];
export const COURSES_METHOD_LABEL: Record<CoursesMethod, string> = { cash: 'מזומן', credit: 'אשראי', standing_order: 'הו״ק' };

/** One typed amount, as received (VAT included, if any). */
export interface CoursesIncome { month: string; method: CoursesMethod; amount: number }

export interface CoursesColumn {
  key: string;
  label: string;
  byMethod: Record<CoursesMethod, number>;
  income: number;
  /** What was paid for the courses, VAT included — comparable to money received. */
  expenses: number;
  result: number;
}

/** Twelve months plus the year total. */
export function buildCoursesReport(entries: CoursesIncome[], coursesExpenses: Expense[], year: number): { months: CoursesColumn[]; total: CoursesColumn } {
  const column = (key: string, label: string, match: (month: string) => boolean): CoursesColumn => {
    const byMethod = Object.fromEntries(COURSES_METHODS.map(m => [m,
      round2(entries.filter(e => e.method === m && match(e.month)).reduce((t, e) => t + e.amount, 0)),
    ])) as Record<CoursesMethod, number>;
    const income = round2(COURSES_METHODS.reduce((t, m) => t + byMethod[m], 0));
    const expenses = round2(coursesExpenses.filter(e => match(e.תאריך.slice(0, 7))).reduce((t, e) => t + (Number(e.סכום) || 0), 0));
    return { key, label, byMethod, income, expenses, result: round2(income - expenses) };
  };
  return {
    months: HEBREW_MONTHS.map((label, i) => column(monthKey(year, i), label, m => m === monthKey(year, i))),
    total: column('total', 'סה״כ', m => m.startsWith(`${year}-`)),
  };
}
