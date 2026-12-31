import { describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { fixedAmount, fixedTotal, isCreditMethod, groupFixed, parseFixedExpenses, type FixedExpense } from '@/lib/fixed-expenses';

const state = vi.hoisted(() => ({ admin: true, saved: [] as Record<string, string>[] }));
vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireAdminUser: async () => (state.admin ? { email: 'a@example.com' } : null),
  forbiddenResponse: () => new Response(null, { status: 403 }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ from: () => ({ upsert: async (r: Record<string, string>) => { state.saved.push(r); return { error: null }; } }) }),
}));
import { PUT } from '@/app/api/finance/fixed-expenses/route';

const e = (name: string, amount: number | null, group = '', active = true, percent: number | null = null): FixedExpense => ({ name, amount, percent, group, active });
const put = (list: unknown) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ list }) }) as unknown as NextRequest);

describe('fixed expenses', () => {
  it('totals only counted rows with an amount', () => {
    expect(fixedTotal([e('שכירות', 5000), e('בזק', 142.5), e('ביטוחים', null), e('כבוי', 99, '', false)], 0)).toBe(5142.5);
  });
  it('a clearing fee is a percent of card sales, never below its minimum', () => {
    const cal = e('כאל', 105, '', true, 1), yatzil = e('יציל', null, '', true, 0.273);
    expect(fixedAmount(cal, 20000)).toBe(200);
    expect(fixedAmount(cal, 5000)).toBe(105);
    expect(fixedAmount(yatzil, 20000)).toBe(54.6);
    expect(fixedAmount(e('ביטוחים', null), 20000)).toBeNull();
    expect(fixedTotal([cal, yatzil], 20000)).toBe(254.6);
  });
  it('recognizes every spelling of a card payment', () => {
    expect(['כרטיס אשראי', 'אשראי', 'תשלום באמצעות כ. אשראי', 'מזומן', null].map(isCreditMethod)).toEqual([true, true, true, false, false]);
  });
  it('groups by heading, rows without one first', () => {
    const g = groupFixed([e('בזק', 1, 'טלפון'), e('שכירות', 2), e('דומיין', 3, 'טלפון')]);
    expect(g.map(x => [x.group, x.items.map(i => i.name)])).toEqual([['', ['שכירות']], ['טלפון', ['בזק', 'דומיין']]]);
  });
  it('tells an empty list from one that cannot be read', () => {
    expect(parseFixedExpenses(null)).toEqual([]);
    expect(parseFixedExpenses('[{"name":"א","amount":5}]')).toEqual([e('א', 5)]);
    expect(parseFixedExpenses('{oops')).toBeNull();
    expect(parseFixedExpenses('[{"name":"","amount":5}]')).toBeNull();
  });
  it('saves a valid list, refuses bad rows and non-admins', async () => {
    expect((await put([e('שכירות', 5000)])).status).toBe(200);
    expect(parseFixedExpenses(state.saved[0].value)).toEqual([e('שכירות', 5000)]);
    for (const bad of [[e('', 5)], [e('א', -1)], [{ name: 'א', amount: '5' }], [e('א', 1, '', true, 0)], [e('א', 1, '', true, 101)], 'x']) expect((await put(bad)).status).toBe(400);
    state.admin = false;
    expect((await put([])).status).toBe(403);
    expect(state.saved).toHaveLength(1);
  });
});
