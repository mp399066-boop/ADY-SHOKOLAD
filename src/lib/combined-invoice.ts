// "חשבונית מרוכזת" — one tax invoice (Morning type 305) for several orders of
// the same customer. Pure, client-safe math; the route
// /api/customers/[id]/combined-invoice sends the result to Morning.
//
// Money rules mirror the single-order function (create-morning-invoice):
//   • stored amounts are sent as-is; the line vatType decides the VAT —
//     0 = added on top (business), 1 = already included, 2 = exempt.
//   • the lines of every order must add up exactly to its סך_הכל_לתשלום.
import { VAT_RATE } from '@/lib/finance';
import { vatAddedOnTop } from '@/lib/order-balance';
import { packageLabel } from '@/lib/packageCapacity';
import { formatDate } from '@/lib/utils';

export const MAX_COMBINED_ORDERS = 100;

export interface SummaryItem {
  סוג_שורה?: string | null;
  גודל_מארז?: number | null;
  כמות?: number | string | null;
  מחיר_ליחידה?: number | string | null;
  סהכ?: number | string | null;
  שם_פריט_מותאם?: string | null;
  נמען_id?: string | null;
  מוצרים_למכירה?: { שם_מוצר: string | null } | null;
  בחירת_פטיפורים_בהזמנה?: { כמות: number | null; סוגי_פטיפורים: { שם_פטיפור: string | null } | null }[] | null;
}

export interface SummaryOrder {
  id: string;
  מספר_הזמנה: string | null;
  תאריך_הזמנה: string | null;
  תאריך_אספקה: string | null;
  סטטוס_הזמנה: string | null;
  סוג_הזמנה: string | null;
  סוג_אספקה?: string | null;
  שם_מקבל?: string | null;
  עיר?: string | null;
  דמי_משלוח: number | string | null;
  סכום_הנחה: number | string | null;
  זיכוי_בשימוש: number | string | null;
  סך_הכל_לתשלום: number | string | null;
  מוצרים_בהזמנה: SummaryItem[];
  נמעני_הזמנה?: { id: string; שם_נמען: string; עיר: string | null }[];
}

export interface VatCustomer { סוג_לקוח?: string | null; פטור_ממעמ?: boolean | null }

/** 0 = VAT added on top, 1 = price includes VAT, 2 = exempt (Morning line vatType). */
export type LineVatType = 0 | 1 | 2;

export function orderVatType(customer: VatCustomer, orderType: string | null | undefined): LineVatType {
  if (customer.פטור_ממעמ === true) return 2;
  return vatAddedOnTop(customer.סוג_לקוח, orderType) ? 0 : 1;
}

export function orderItemName(item: SummaryItem): string {
  if (item.סוג_שורה === 'מארז') return packageLabel(item.גודל_מארז);
  if (item.סוג_שורה === 'מוצר_ידני' || item.סוג_שורה === 'תוספת_תשלום') {
    return (item.שם_פריט_מותאם ?? '').trim() || (Number(item.מחיר_ליחידה) < 0 ? 'הנחה' : 'פריט');
  }
  return (item.מוצרים_למכירה?.שם_מוצר ?? '').trim() || 'פריט';
}

/** Any document that isn't a plain receipt already invoices the order. */
export function isTaxDocument(docType: string | null | undefined): boolean {
  return docType !== 'receipt';
}

export interface InvoiceLine { description: string; quantity: number; price: number; vatType: LineVatType }

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
const lineCents = (l: InvoiceLine) => Math.round(l.price * l.quantity * 100);

/** One order as invoice lines: "date · product", delivery, discount, credit. */
function orderLines(order: SummaryOrder, vatType: LineVatType): InvoiceLine[] {
  const date = formatDate(order.תאריך_הזמנה);
  const add = (text: string, quantity: number, price: number): InvoiceLine =>
    ({ description: `${date} · ${text}`, quantity, price, vatType });

  const lines = order.מוצרים_בהזמנה.map(i =>
    add(orderItemName(i), Number(i.כמות) || 1, Number(i.מחיר_ליחידה) || 0));
  if (cents(order.דמי_משלוח) > 0) lines.push(add('דמי משלוח', 1, Number(order.דמי_משלוח)));
  if (cents(order.זיכוי_בשימוש) > 0) lines.push(add('זיכוי', 1, -Number(order.זיכוי_בשימוש)));

  // What's left is the discount (already inside the stored total) or a
  // rounding difference; either way the order must land on its own total.
  const diff = cents(order.סך_הכל_לתשלום) - lines.reduce((s, l) => s + lineCents(l), 0);
  if (diff !== 0) {
    const text = diff < 0 && cents(order.סכום_הנחה) > 0 ? 'הנחה' : Math.abs(diff) < 100 ? 'עיגול' : 'התאמה לסכום ההזמנה';
    lines.push(add(text, 1, diff / 100));
  }
  return lines;
}

export interface CombinedInvoice {
  vatType: LineVatType;
  lines: InvoiceLine[];
  /** Sum of the lines as stored (before VAT for business customers). */
  linesTotal: number;
  vat: number;
  /** What the customer pays. */
  total: number;
  /** Each order's part of `total`; the parts add up to it exactly. */
  shares: { orderId: string; amount: number }[];
}

export function buildCombinedInvoice(
  orders: SummaryOrder[],
  customer: VatCustomer,
): { ok: true; invoice: CombinedInvoice } | { ok: false; error: string } {
  if (orders.length === 0) return { ok: false, error: 'לא נבחרו הזמנות' };
  const label = (o: SummaryOrder) => o.מספר_הזמנה || formatDate(o.תאריך_הזמנה);

  for (const o of orders) {
    if (o.סטטוס_הזמנה === 'טיוטה' || o.סטטוס_הזמנה === 'בוטלה') {
      return { ok: false, error: `הזמנה ${label(o)} היא ${o.סטטוס_הזמנה === 'טיוטה' ? 'טיוטה' : 'הזמנה שבוטלה'} — יש להסיר אותה מהבחירה` };
    }
    if (cents(o.סך_הכל_לתשלום) <= 0) return { ok: false, error: `להזמנה ${label(o)} אין סכום לתשלום — יש להסיר אותה מהבחירה` };
  }
  const vatTypes = new Set(orders.map(o => orderVatType(customer, o.סוג_הזמנה)));
  if (vatTypes.size > 1) {
    return { ok: false, error: 'נבחרו יחד הזמנות סאטמר (כולל מע״מ) והזמנות רגילות (לפני מע״מ). יש להפיק חשבונית נפרדת לכל סוג.' };
  }
  const vatType = [...vatTypes][0];

  const sorted = [...orders].sort((a, b) =>
    String(a.תאריך_הזמנה ?? '').localeCompare(String(b.תאריך_הזמנה ?? '')) || a.id.localeCompare(b.id));
  const lines = sorted.flatMap(o => orderLines(o, vatType));
  const net = lines.reduce((s, l) => s + lineCents(l), 0);
  const gross = vatType === 0 ? Math.round(net * (1 + VAT_RATE)) : net;
  const vat = vatType === 0 ? gross - net : vatType === 1 ? gross - Math.round(gross / (1 + VAT_RATE)) : 0;

  // Running rounding, so the parts always add up to the invoice total.
  let netSoFar = 0;
  let grossSoFar = 0;
  const shares = sorted.map(o => {
    netSoFar += cents(o.סך_הכל_לתשלום);
    const upTo = vatType === 0 ? Math.round(netSoFar * (1 + VAT_RATE)) : netSoFar;
    const amount = (upTo - grossSoFar) / 100;
    grossSoFar = upTo;
    return { orderId: o.id, amount };
  });
  if (grossSoFar !== gross) return { ok: false, error: 'סכום החשבונית לא תואם לסכום ההזמנות — החשבונית לא הופקה' };

  return { ok: true, invoice: { vatType, lines, linesTotal: net / 100, vat: vat / 100, total: gross / 100, shares } };
}
