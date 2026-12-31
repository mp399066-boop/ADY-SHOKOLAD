import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ auth: true, tables: {} as Record<string, Record<string, unknown>[]> }));

vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireManagementUser: async () => (db.auth ? { email: 'admin@example.com' } : null),
  unauthorizedResponse: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/activity-log', () => ({ logActivity: async () => {}, userActor: () => ({}) }));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (t: string) => ({
      select: () => ({ in: async (c: string, v: unknown[]) => ({ data: db.tables[t].filter(r => v.includes(r[c])), error: null }) }),
      insert: async (rows: Row[]) => { db.tables[t].push(...rows); return { error: null }; },
    }),
  }),
}));

import { POST } from '@/app/api/orders/bulk/route';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mark = async (ids: string[], extra: Row = { documentType: 'tax_invoice' }) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'mark_manual_invoice', ids, ...extra }) }) as unknown as NextRequest);
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  db.auth = true;
  db.tables = {
    הזמנות: ['חדשה', 'הושלמה בהצלחה', 'בוטלה', 'טיוטה', 'נשלחה'].map((s, i) => ({ id: uid(i + 1), מספר_הזמנה: `N${i + 1}`, לקוח_id: uid(50), סטטוס_הזמנה: s })),
    חשבוניות: [{ הזמנה_id: uid(2), סוג_מסמך: 'tax_invoice' }, { הזמנה_id: uid(5), סוג_מסמך: 'receipt' }],
  };
});

describe('POST /api/orders/bulk mark_manual_invoice', () => {
  it('marks only orders without a tax document, skipping drafts and cancelled', async () => {
    const { json } = await mark([1, 2, 3, 4, 5].map(uid), { documentType: 'tax_invoice', documentNumber: ' 77 ' });
    expect(json.marked).toBe(2);
    expect(json.skipped.map((s: Row) => s.number)).toEqual(['N2', 'N3', 'N4']);
    expect(db.tables['חשבוניות'].slice(2)).toEqual([1, 5].map(n => expect.objectContaining({
      הזמנה_id: uid(n), לקוח_id: uid(50), מספר_חשבונית: '77', מקור: 'manual_morning', סטטוס: 'issued_manually',
    })));
  });
  it('running it twice, or with a repeated id, adds no second row', async () => {
    expect((await mark([uid(1), uid(1)])).json.marked).toBe(1);
    expect((await mark([uid(1)])).json.marked).toBe(0);
    expect(db.tables['חשבוניות']).toHaveLength(3);
  });
  it('a receipt may be added next to a tax invoice, but not twice', async () => {
    expect((await mark([uid(2), uid(5)], { documentType: 'receipt' })).json.marked).toBe(1);
  });
  it('rejects bad input and unauthorized users', async () => {
    expect((await mark([uid(1)], { documentType: 'other' })).status).toBe(400);
    expect((await mark(['x'])).status).toBe(400);
    db.auth = false;
    expect((await mark([uid(1)])).status).toBe(401);
    expect(db.tables['חשבוניות']).toHaveLength(2);
  });
});
