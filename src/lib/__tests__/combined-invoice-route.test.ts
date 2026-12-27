import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';

const state = vi.hoisted(() => ({
  user: null as object | null,
  docs: [] as object[],
  inserted: [] as Record<string, unknown>[][],
  insertErrors: 0,
  enabled: true,
}));

const order = (id: string, date: string) => ({
  id, מספר_הזמנה: `ORD-${id[0]}`, תאריך_הזמנה: date, תאריך_אספקה: null, סטטוס_הזמנה: 'הושלמה בהצלחה', סוג_הזמנה: 'רגיל',
  דמי_משלוח: 0, סכום_הנחה: 0, זיכוי_בשימוש: 0, סך_הכל_לתשלום: 100,
  מוצרים_בהזמנה: [{ סוג_שורה: 'מוצר', כמות: 2, מחיר_ליחידה: 50, מוצרים_למכירה: { שם_מוצר: 'פרלינים' } }],
});

vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireManagementUser: async () => state.user,
  unauthorizedResponse: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/activity-log', () => ({ logActivity: async () => {}, userActor: () => ({ type: 'user' }) }));
vi.mock('@/lib/system-services', () => ({
  isServiceEnabled: async () => state.enabled, logServiceRun: async () => {}, SERVICE_DISABLED_MESSAGE: 'כבוי',
}));
vi.mock('@/lib/morning-pdf', () => ({ getMorningToken: async () => 'token' }));
vi.mock('@/lib/customer-orders-server', async orig => ({
  ...(await orig<object>()),
  loadCustomerOrders: async (_: unknown, __: string, ids: string[]) => ({
    orders: [order(A, '2026-11-01'), order(B, '2026-11-30')].filter(o => ids.includes(o.id)), error: null,
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (table: string) => table === 'לקוחות'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { שם_פרטי: 'קייטרינג', שם_משפחה: 'בדיקה', סוג_לקוח: 'עסקי - קבוע' }, error: null }) }) }) }
      : {
          select: () => ({ in: async () => ({ data: state.docs, error: null }) }),
          insert: async (rows: Record<string, unknown>[]) => {
            if (state.insertErrors > 0) { state.insertErrors--; return { error: { code: 'X', message: 'x' } }; }
            state.inserted.push(rows);
            return { error: null };
          },
        },
  }),
}));

import { POST } from '@/app/api/customers/[id]/combined-invoice/route';

const call = async (body: object) => {
  const res = await POST(
    new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never,
    { params: Promise.resolve({ id: CUSTOMER }) },
  );
  return { status: res.status, json: await res.json() };
};
const morning = vi.fn();

beforeEach(() => {
  Object.assign(state, { user: { id: 'u', email: 'a@b.c', role: 'admin' }, docs: [], inserted: [], insertErrors: 0, enabled: true });
  morning.mockReset().mockImplementation(async () => new Response(JSON.stringify({ id: 'doc1', number: 60500 }), { status: 201 }));
  vi.stubGlobal('fetch', morning);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const issue = { orderIds: [A, B], expectedTotal: 236 };

describe('POST combined-invoice', () => {
  it('needs a management user and valid ids', async () => {
    expect((await call({ orderIds: ['x'] })).status).toBe(400);
    state.user = null;
    expect((await call(issue)).status).toBe(401);
    expect(morning).not.toHaveBeenCalled();
  });

  it('preview issues nothing', async () => {
    expect((await call({ orderIds: [A, B], preview: true })).json).toMatchObject({ linesTotal: 200, vat: 36, total: 236 });
    expect(morning).not.toHaveBeenCalled();
    expect(state.inserted).toEqual([]);
  });

  it('sends one tax invoice and records it on every order', async () => {
    const r = await call({ ...issue, notes: ' תודה ' });
    expect(r).toMatchObject({ status: 200, json: { ok: true, invoiceNumber: '60500', total: 236 } });
    expect(morning).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(morning.mock.calls[0][1].body);
    expect(sent).toMatchObject({ type: 305, vatType: 0, currency: 'ILS', remarks: 'תודה', client: { name: 'קייטרינג בדיקה' } });
    expect(sent.income).toHaveLength(2);
    expect(sent.payment).toBeUndefined();
    expect(state.inserted[0].map(x => [x.הזמנה_id, x.מספר_חשבונית, x.סכום, x.סוג_מסמך])).toEqual([
      [A, '60500', 118, 'tax_invoice'], [B, '60500', 118, 'tax_invoice'],
    ]);
  });

  it('stops when an order is already invoiced, the total changed or the service is off', async () => {
    expect((await call({ ...issue, expectedTotal: 200 })).status).toBe(409);
    expect((await call({ orderIds: [A, B] })).status).toBe(409);
    state.enabled = false;
    expect((await call(issue)).status).toBe(503);
    state.docs = [{ הזמנה_id: B, סוג_מסמך: 'invoice_receipt' }];
    const r = await call(issue);
    expect(r.status).toBe(409);
    expect(r.json.error).toContain('ORD-3');
    expect(morning).not.toHaveBeenCalled();
  });

  it('refusal or no answer from Morning records nothing', async () => {
    morning.mockResolvedValueOnce(new Response(JSON.stringify({ errorCode: 1, errorMessage: 'לא תקין' }), { status: 400 }));
    expect((await call(issue)).json.error).toContain('לא תקין');
    morning.mockRejectedValueOnce(new Error('timeout'));
    expect((await call(issue)).json.error).toContain('יש לבדוק במורנינג');
    expect(state.inserted).toEqual([]);
  });

  it('issued but not saved: retries once, then warns not to issue again', async () => {
    state.insertErrors = 1;
    expect((await call(issue)).status).toBe(200);
    state.insertErrors = 2;
    const r = await call(issue);
    expect(r.status).toBe(500);
    expect(r.json.error).toContain('60500');
  });
});
