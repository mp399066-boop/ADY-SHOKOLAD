// "סיכום הזמנות" — one document listing several orders of a customer: date,
// what was ordered, for whom and how much. Builds A4 HTML blocks in the look
// of the single-order summary; the browser turns them into a PDF.
import { VAT_RATE } from '@/lib/finance';
import { formatDate } from '@/lib/utils';
import { orderItemName, orderVatType, type SummaryItem, type SummaryOrder, type VatCustomer } from '@/lib/combined-invoice';

export const SUMMARY_WIDTH = 794;
const ROWS_PER_BLOCK = 16;

export const SUMMARY_CSS = `
.blk{width:${SUMMARY_WIDTH}px;box-sizing:border-box;padding:6px 36px;direction:rtl;text-align:right;font-family:Arial,Helvetica,sans-serif;color:#2A1C12;font-size:14px;line-height:1.5;background:#fff}
.blk .brand{text-align:center;font-size:18px;font-weight:700;padding-top:10px}
.blk .brand-en{text-align:center;font-size:11px;color:#B0A090;padding-bottom:12px;border-bottom:1px solid #F0EAE0}
.blk h1{font-size:23px;margin:16px 0 4px}
.blk .meta{color:#8A7664;font-size:13px}
.blk .bar{background:#FAF7F2;border:1px solid #EDE5D6;border-top:2px solid #C6A77D;padding:4px 14px 13px;margin-top:10px}
.blk .bar b{font-size:15px}
.blk .to{color:#5C4A38;font-size:13.5px}
.blk .who{font-weight:700;color:#8B5E34;padding:8px 14px 2px}
.blk table{width:100%;border-collapse:collapse}
.blk td{padding:3px 14px 11px;border-bottom:1px solid #F0EAE0;vertical-align:top}
.blk td.n{text-align:left;white-space:nowrap;color:#5C4A38;width:1%}
.blk .pf{font-size:12.5px;color:#8A7664}
.blk tr.sum td{font-weight:700;border-bottom:none}
.blk .grand{border-top:2px solid #C6A77D;margin-top:14px}
.blk .grand tr.total td{font-size:18px;font-weight:700;color:#8B5E34;border-bottom:none}`;

export function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}
const esc = escapeHtml;
const money = (n: number) => `${n.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₪`;
const round2 = (n: number) => Math.round(n * 100) / 100;

const place = (name: string, city?: string | null) => [name.trim(), (city ?? '').trim()].filter(Boolean).join(', ');

/** Who the order was for: the recipients, the named receiver, or the customer. */
export function orderRecipientLabel(order: SummaryOrder, customerName: string): string {
  const many = order.נמעני_הזמנה ?? [];
  if (many.length > 1) return `${many.length} נמענים`;
  if (many.length === 1) return place(many[0].שם_נמען, many[0].עיר);
  return place((order.שם_מקבל ?? '').trim() || customerName, order.עיר);
}

/** What the customer pays for one order, VAT included. */
export function orderGross(order: SummaryOrder, customer: VatCustomer): number {
  const total = Number(order.סך_הכל_לתשלום) || 0;
  return round2(orderVatType(customer, order.סוג_הזמנה) === 0 ? total * (1 + VAT_RATE) : total);
}

function itemRow(item: SummaryItem, showPrices: boolean): string {
  const qty = Number(item.כמות) || 1;
  const petitFours = (item.בחירת_פטיפורים_בהזמנה ?? [])
    .filter(s => s.סוגי_פטיפורים?.שם_פטיפור && Number(s.כמות) > 0)
    .map(s => `${s.סוגי_פטיפורים!.שם_פטיפור} × ${s.כמות}`).join(', ');
  const price = Number(item.מחיר_ליחידה) || 0;
  return `<tr><td>${esc(orderItemName(item))}${petitFours ? `<div class="pf">${esc(petitFours)}</div>` : ''}</td>`
    + `<td class="n">${esc(qty)} יח׳</td>`
    + (showPrices ? `<td class="n">${money(round2(qty * price))}</td>` : '')
    + '</tr>';
}

function orderBlocks(order: SummaryOrder, customer: VatCustomer, customerName: string, showPrices: boolean): string[] {
  const recipients = order.נמעני_הזמנה ?? [];
  const known = new Set(recipients.map(r => r.id));
  const groups = recipients.length > 1
    ? [
        ...recipients.map(r => ({ who: place(r.שם_נמען, r.עיר), items: order.מוצרים_בהזמנה.filter(i => i.נמען_id === r.id) })),
        { who: 'כללי להזמנה', items: order.מוצרים_בהזמנה.filter(i => !i.נמען_id || !known.has(i.נמען_id)) },
      ].filter((g, i) => g.items.length > 0 || i < recipients.length)
    : [{ who: '', items: order.מוצרים_בהזמנה }];

  // Each piece is a run of rows that stays together on a page.
  const pieces: string[] = [];
  for (const g of groups) {
    for (let i = 0; i === 0 || i < g.items.length; i += ROWS_PER_BLOCK) {
      const who = g.who ? `<div class="who">עבור: ${esc(g.who)}${i > 0 ? ' (המשך)' : ''}</div>` : '';
      pieces.push(`${who}<table>${g.items.slice(i, i + ROWS_PER_BLOCK).map(it => itemRow(it, showPrices)).join('')}</table>`);
    }
  }

  const delivery = order.תאריך_אספקה ? ` · אספקה: ${esc(formatDate(order.תאריך_אספקה))}` : '';
  pieces[0] = `<div class="bar"><b>תאריך הזמנה: ${esc(formatDate(order.תאריך_הזמנה))}</b>`
    + `<span class="meta">${delivery} · הזמנה ${esc(order.מספר_הזמנה)}</span>`
    + `<div class="to">עבור: ${esc(orderRecipientLabel(order, customerName))}</div></div>${pieces[0]}`;

  if (showPrices) {
    const vatOnTop = orderVatType(customer, order.סוג_הזמנה) === 0;
    const total = Number(order.סך_הכל_לתשלום) || 0;
    const extra: [string, number][] = [
      ['דמי משלוח', Number(order.דמי_משלוח) || 0],
      ['הנחה', -(Number(order.סכום_הנחה) || 0)],
      ['זיכוי', -(Number(order.זיכוי_בשימוש) || 0)],
    ];
    const rows = extra.filter(([, n]) => n !== 0).map(([l, n]) => `<tr><td>${l}</td><td class="n">${money(n)}</td></tr>`).join('');
    pieces[pieces.length - 1] += `<table>${rows}<tr class="sum"><td>סה״כ הזמנה${vatOnTop ? ' (לפני מע״מ)' : ''}</td><td class="n">${money(total)}</td></tr></table>`;
  }
  return pieces;
}

export interface OrdersSummaryInput {
  businessName: string;
  customerName: string;
  customer: VatCustomer;
  orders: SummaryOrder[];
  showPrices: boolean;
}

export function ordersSummaryBlocks(d: OrdersSummaryInput): string[] {
  const orders = [...d.orders].sort((a, b) =>
    String(a.תאריך_הזמנה ?? '').localeCompare(String(b.תאריך_הזמנה ?? '')) || a.id.localeCompare(b.id));
  const from = formatDate(orders[0]?.תאריך_הזמנה ?? null);
  const to = formatDate(orders[orders.length - 1]?.תאריך_הזמנה ?? null);
  const period = from === to ? from : `${from} עד ${to}`;

  const blocks = [
    `<div class="brand">${esc(d.businessName)}</div><div class="brand-en">ADI CHOCOLATE BOUTIQUE</div>`
    + `<h1>סיכום הזמנות — ${esc(d.customerName)}</h1><div class="meta">${orders.length} הזמנות · ${esc(period)}</div>`,
    ...orders.flatMap(o => orderBlocks(o, d.customer, d.customerName, d.showPrices)),
  ];
  if (d.showPrices) {
    const net = round2(orders.reduce((s, o) => s + (Number(o.סך_הכל_לתשלום) || 0), 0));
    const gross = round2(orders.reduce((s, o) => s + orderGross(o, d.customer), 0));
    const vatRows = gross !== net
      ? `<tr><td>סה״כ לפני תוספת מע״מ</td><td class="n">${money(net)}</td></tr><tr><td>מע״מ 18%</td><td class="n">${money(round2(gross - net))}</td></tr>`
      : '';
    blocks.push(`<div class="grand"><table>${vatRows}<tr class="total"><td>סה״כ ${orders.length} הזמנות${gross !== net ? ' כולל מע״מ' : ''}</td><td class="n">${money(gross)}</td></tr></table></div>`);
  }
  return blocks;
}
