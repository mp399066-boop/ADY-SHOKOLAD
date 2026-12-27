import { describe, it, expect } from 'vitest';
import { buildCombinedInvoice, isTaxDocument, type SummaryOrder } from '@/lib/combined-invoice';
import { ordersSummaryBlocks } from '@/lib/orders-summary';

const order = (id: string, over: Partial<SummaryOrder> = {}): SummaryOrder => ({
  id, מספר_הזמנה: `ORD-${id}`, תאריך_הזמנה: '2026-11-01', תאריך_אספקה: null, סטטוס_הזמנה: 'הושלמה בהצלחה',
  סוג_הזמנה: 'רגיל', דמי_משלוח: 0, סכום_הנחה: 0, זיכוי_בשימוש: 0, סך_הכל_לתשלום: 100,
  מוצרים_בהזמנה: [{ סוג_שורה: 'מוצר', כמות: 2, מחיר_ליחידה: 50, מוצרים_למכירה: { שם_מוצר: 'פרלינים' } }],
  ...over,
});
const business = { סוג_לקוח: 'עסקי - קבוע' };
const build = (orders: SummaryOrder[], c = business as Parameters<typeof buildCombinedInvoice>[1]) => {
  const r = buildCombinedInvoice(orders, c);
  if (!r.ok) throw new Error(r.error);
  return r.invoice;
};

describe('combined invoice', () => {
  it('business: date, product and quantity on each line, VAT on top, oldest first', () => {
    const inv = build([order('b', { תאריך_הזמנה: '2026-11-30' }), order('a')]);
    expect(inv.lines).toEqual([
      { description: '01/11/2026 · פרלינים', quantity: 2, price: 50, vatType: 0 },
      { description: '30/11/2026 · פרלינים', quantity: 2, price: 50, vatType: 0 },
    ]);
    expect([inv.linesTotal, inv.vat, inv.total]).toEqual([200, 36, 236]);
  });

  it('private and סאטמר prices already include VAT; exempt has none', () => {
    expect(build([order('a')], { סוג_לקוח: 'פרטי' })).toMatchObject({ total: 100, vat: 15.25, vatType: 1 });
    expect(build([order('a', { סוג_הזמנה: 'סאטמר' })])).toMatchObject({ total: 100, vatType: 1 });
    expect(build([order('a')], { סוג_לקוח: 'עסקי', פטור_ממעמ: true })).toMatchObject({ total: 100, vat: 0, vatType: 2 });
  });

  it('delivery, discount and credit land exactly on the order total', () => {
    const inv = build([order('a', { דמי_משלוח: 30, סכום_הנחה: 10, זיכוי_בשימוש: 5, סך_הכל_לתשלום: 115 })]);
    expect(inv.lines.map(l => [l.description.split(' · ')[1], l.price])).toEqual([
      ['פרלינים', 50], ['דמי משלוח', 30], ['זיכוי', -5], ['הנחה', -10],
    ]);
    expect(inv.linesTotal).toBe(115);
  });

  it('order parts add up to the total even with agorot rounding', () => {
    const orders = ['a', 'b', 'c'].map(id => order(id, {
      סך_הכל_לתשלום: 33.33, מוצרים_בהזמנה: [{ סוג_שורה: 'מוצר', כמות: 1, מחיר_ליחידה: 33.33 }],
    }));
    const inv = build(orders);
    expect(inv.total).toBe(117.99);
    expect(Math.round(inv.shares.reduce((s, x) => s + x.amount, 0) * 100)).toBe(11799);
  });

  it('refuses mixed VAT, cancelled orders and zero totals', () => {
    expect(buildCombinedInvoice([order('a'), order('b', { סוג_הזמנה: 'סאטמר' })], business).ok).toBe(false);
    expect(buildCombinedInvoice([order('a', { סטטוס_הזמנה: 'בוטלה' })], business).ok).toBe(false);
    expect(buildCombinedInvoice([order('a', { סך_הכל_לתשלום: 0 })], business).ok).toBe(false);
    expect(buildCombinedInvoice([], business).ok).toBe(false);
  });

  it('a plain receipt does not count as an invoice', () => {
    expect(['receipt', 'tax_invoice', 'invoice_receipt', null].map(isTaxDocument)).toEqual([false, true, true, true]);
  });
});

describe('orders summary', () => {
  const render = (orders: SummaryOrder[], showPrices = true, customer = { סוג_לקוח: 'בארטר' }) =>
    ordersSummaryBlocks({ businessName: 'עדי', customerName: 'קראט', customer, orders, showPrices }).join('');

  it('shows date, items and receiver, and escapes free text', () => {
    const html = render([order('a', { שם_מקבל: '<b>לוי</b>', עיר: 'בני ברק' })]);
    expect(html).toContain('01/11/2026');
    expect(html).toContain('פרלינים');
    expect(html).toContain('&lt;b&gt;לוי&lt;/b&gt;, בני ברק');
  });

  it('several recipients: each one with their own items', () => {
    const html = render([order('a', {
      נמעני_הזמנה: [{ id: '1', שם_נמען: 'ראשון', עיר: null }, { id: '2', שם_נמען: 'שני', עיר: null }],
      מוצרים_בהזמנה: [
        { סוג_שורה: 'מוצר_ידני', שם_פריט_מותאם: 'עוגה', כמות: 1, מחיר_ליחידה: 40, נמען_id: '2' },
        { סוג_שורה: 'מוצר_ידני', שם_פריט_מותאם: 'מגש', כמות: 1, מחיר_ליחידה: 60, נמען_id: '1' },
      ],
    })]);
    expect(html).toContain('2 נמענים');
    expect(html.indexOf('ראשון')).toBeLessThan(html.indexOf('מגש'));
    expect(html.indexOf('מגש')).toBeLessThan(html.indexOf('שני'));
    expect(html.indexOf('שני')).toBeLessThan(html.indexOf('עוגה'));
  });

  it('prices can be hidden; business totals include VAT', () => {
    expect(render([order('a')], false)).not.toContain('₪');
    expect(render([order('a')], true, business)).toContain('118.00 ₪');
  });
});
