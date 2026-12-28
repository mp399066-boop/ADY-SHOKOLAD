import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], admin: true, failAt: 0, writes: 0 }));

vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireAdminUser: async () => (db.admin ? { email: 'admin@example.com' } : null),
  forbiddenResponse: () => new Response(null, { status: 403 }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null, del = false;
      const q = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        delete: () => { del = true; return q; },
        in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return q; },
        eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
        maybeSingle: async () => ({ data: table === 'ספקים' && filters[0]({ id: SUPPLIER }) ? { שם_ספק: 'ספק מהרשימה' } : null, error: null }),
        then: (ok: (v: unknown) => void) => {
          if (++db.writes === db.failAt) return ok({ data: null, error: { code: 'XX000', message: 'boom' } });
          const hit = db.rows.filter(r => filters.every(f => f(r)));
          if (del) db.rows = db.rows.filter(r => !hit.includes(r));
          else hit.forEach(r => Object.assign(r, patch));
          ok({ data: hit.map(r => ({ ...r })), error: null });
        },
      };
      return q;
    },
  }),
}));

import { POST } from '@/app/api/finance/expenses/bulk/route';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUPPLIER = uid(900);
const call = async (body: unknown) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as unknown as NextRequest);
  return { status: res.status, json: res.status === 403 ? null : await res.json() };
};
const update = (ids: string[], changes: Row) => call({ action: 'update', ids, changes });

beforeEach(() => {
  Object.assign(db, { admin: true, failAt: 0, writes: 0 });
  db.rows = [118, 236, 118, -59].map((sum, i) => ({ id: uid(i + 1), סכום: sum, מעמ: 0, קטגוריה: 'אחר', שם_ספק: 'א', ספק_id: SUPPLIER, הערות: 'ישן' }));
});

describe('POST /api/finance/expenses/bulk', () => {
  it('changes only the fields sent, only on the selected rows', async () => {
    expect((await update([uid(1), uid(2), uid(2)], { קטגוריה: 'חשמל' })).json).toEqual({ count: 2 });
    expect(db.rows.map(r => r['קטגוריה'])).toEqual(['חשמל', 'חשמל', 'אחר', 'אחר']);
    expect(db.rows[0]).toMatchObject({ סכום: 118, מעמ: 0, שם_ספק: 'א', הערות: 'ישן' });
  });
  it('VAT is worked out per amount, credits included, and can be cleared', async () => {
    await update(db.rows.map(r => r.id as string), { מעמ: 'included' });
    expect(db.rows.map(r => r['מעמ'])).toEqual([18, 36, 18, -9]);
    await update([uid(2)], { מעמ: 'none' });
    expect(db.rows.map(r => r['מעמ'])).toEqual([18, 0, 18, -9]);
  });
  it('supplier: from the list takes its name; a free name drops the link', async () => {
    await update([uid(1)], { ספק_id: SUPPLIER });
    expect(db.rows[0]['שם_ספק']).toBe('ספק מהרשימה');
    await update([uid(1)], { שם_ספק: 'חברת החשמל' });
    expect(db.rows[0]).toMatchObject({ שם_ספק: 'חברת החשמל', ספק_id: null });
    expect((await update([uid(1)], { ספק_id: uid(901) })).status).toBe(400);
  });
  it('deletes only the selected rows', async () => {
    expect((await call({ action: 'delete', ids: [uid(1), uid(3)] })).json).toEqual({ count: 2 });
    expect(db.rows.map(r => r.id)).toEqual([uid(2), uid(4)]);
  });
  it('refuses amounts, unknown fields, empty changes and non-admins', async () => {
    for (const changes of [{ סכום: 5 }, { קופה: 'בית' }, {}, { קטגוריה: ' ' }, { תאריך: '2026-02-31' }]) {
      expect((await update([uid(1)], changes)).status).toBe(400);
    }
    expect((await call({ action: 'delete', ids: [] })).status).toBe(400);
    db.admin = false;
    expect((await call({ action: 'delete', ids: [uid(1)] })).status).toBe(403);
    expect(db.rows).toHaveLength(4);
  });
  it('says so when it stopped part-way', async () => {
    db.failAt = 2;
    const ids = Array.from({ length: 201 }, (_, i) => uid(i + 1));
    const { status, json } = await call({ action: 'delete', ids });
    expect(status).toBe(500);
    expect(json.error).toContain('נעצר באמצע');
  });
});
