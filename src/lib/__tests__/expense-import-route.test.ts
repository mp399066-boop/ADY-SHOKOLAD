import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({ saved: [] as Record<string, unknown>[], inserted: [] as Record<string, unknown>[] }));

vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireAdminUser: async () => ({ email: 'admin@example.com' }),
  forbiddenResponse: () => new Response(null, { status: 403 }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q, gte: () => q, lte: () => q, order: () => q,
        range: async () => ({ data: db.saved, error: null }),
        insert: async (rows: Record<string, unknown>[]) => { db.inserted.push(...rows); return { error: null }; },
        then: (res: (v: unknown) => void) => res({ data: table === 'ספקים' ? [] : db.saved, error: null }),
      };
      return q;
    },
  }),
}));

import { POST } from '@/app/api/finance/expenses/import/route';

const row = (סכום: number, תיאור = '') => ({ תאריך: '2026-12-01', שם_ספק: 'ספק א', קטגוריה: 'אחר', סכום, מעמ: 0, תיאור });
const call = async (body: unknown) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as unknown as NextRequest);
  return { status: res.status, json: await res.json() };
};

describe('POST /api/finance/expenses/import', () => {
  beforeEach(() => { db.saved = [{ id: '1', ...row(100), מספר_מסמך: null }]; db.inserted = []; });
  const rows = [{ ...row(0) }, row(100), row(200, 'א'), row(200, 'ב')]; // invalid, saved, new, repeat

  it('dryRun reports every row by its request index and writes nothing', async () => {
    const { json } = await call({ rows, dryRun: true });
    expect(json.checks.map((c: { status: string }) => c.status)).toEqual(['invalid', 'exists', 'new', 'repeat']);
    expect(json.checks[3].of).toBe(2);
    expect(db.inserted).toHaveLength(0);
  });
  it('dryRun works when every row is invalid', async () => {
    expect((await call({ rows: [row(0)], dryRun: true })).json.checks[0].status).toBe('invalid');
  });
  it('skips duplicates that were not approved', async () => {
    expect((await call({ rows })).json).toMatchObject({ inserted: 1, duplicates: 2 });
  });
  it('inserts exactly the duplicate that was approved', async () => {
    expect((await call({ rows, force: [3] })).json).toMatchObject({ inserted: 2, duplicates: 1 });
    expect(db.inserted.map(r => r['תיאור'])).toEqual(['א', 'ב']);
  });
  it('holds back a row with a changed reference until it is approved', async () => {
    const near = [{ ...row(100), מספר_מסמך: 'A1' }];
    expect((await call({ rows: [row(0), ...near], dryRun: true })).json.checks[1].status).toBe('similar');
    expect((await call({ rows: near })).json).toMatchObject({ inserted: 0, duplicates: 1 });
    expect((await call({ rows: near, force: [0] })).json).toMatchObject({ inserted: 1, duplicates: 0 });
  });
  it('rejects a bad force list', async () => {
    expect((await call({ rows, force: ['x'] })).status).toBe(400);
  });
});
