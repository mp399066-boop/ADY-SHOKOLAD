import { describe, expect, it } from 'vitest';
import { buildCoursesReport } from '@/lib/courses-income';
import type { Expense } from '@/lib/finance';

const expense = (תאריך: string, סכום: number) => ({ id: תאריך, תאריך, סכום, מעמ: 0, קופה: 'קורסים' }) as Expense;

describe('buildCoursesReport', () => {
  const r = buildCoursesReport([
    { month: '2026-01', method: 'cash', amount: 100 },
    { month: '2026-01', method: 'credit', amount: 50.5 },
    { month: '2026-02', method: 'standing_order', amount: 30 },
    { month: '2025-12', method: 'cash', amount: 999 },
  ], [expense('2026-01-15', 200), expense('2026-02-01', 10)], 2026);

  it('sums the three rows against that month’s expenses', () =>
    expect(r.months[0]).toMatchObject({ income: 150.5, expenses: 200, result: -49.5 }));
  it('totals only the shown year', () =>
    expect(r.total).toMatchObject({ income: 180.5, expenses: 210, result: -29.5, byMethod: { cash: 100, credit: 50.5, standing_order: 30 } }));
});
