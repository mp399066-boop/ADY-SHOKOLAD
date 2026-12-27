'use client';

// "סיכום וחשבונית מרוכזת" on the customer page: pick several orders, then
// download one PDF summary of all of them or issue one tax invoice for them.
import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, FileText } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/Input';
import { BRAND } from '@/constants/theme';
import { formatCurrency, formatDate } from '@/lib/utils';
import { isTaxDocument, MAX_COMBINED_ORDERS, type InvoiceLine, type LineVatType, type SummaryOrder } from '@/lib/combined-invoice';
import type { Customer, Invoice, Order } from '@/types/database';

interface Props {
  customer: Customer & { הזמנות: Order[]; חשבוניות: Invoice[] };
  onClose: () => void;
  /** Called after a document was issued so the page can reload the customer. */
  onIssued: () => void;
}

interface Preview { orderIds: string[]; lines: InvoiceLine[]; linesTotal: number; vat: number; total: number; vatType: LineVatType }

const BUSINESS_NAME = 'עדי תכשיט שוקולד';

export function CustomerOrdersModal({ customer, onClose, onIssued }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [showPrices, setShowPrices] = useState(true);
  const [busy, setBusy] = useState<'pdf' | 'preview' | 'issue' | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notes, setNotes] = useState('');
  const [issued, setIssued] = useState<{ number: string; orderId: string } | null>(null);
  const [error, setError] = useState('');

  const customerName = `${customer.שם_פרטי ?? ''} ${customer.שם_משפחה ?? ''}`.trim();

  const invoiceByOrder = useMemo(() => {
    const map = new Map<string, string>();
    for (const inv of customer.חשבוניות) {
      if (isTaxDocument(inv.סוג_מסמך)) map.set(inv.הזמנה_id, (inv.מספר_חשבונית ?? '').replace(/^manual:/, '').trim());
    }
    return map;
  }, [customer.חשבוניות]);

  const visible = useMemo(() => customer.הזמנות
    .filter(o => o.סטטוס_הזמנה !== 'טיוטה' && o.סטטוס_הזמנה !== 'בוטלה')
    .filter(o => !from || (o.תאריך_הזמנה ?? '') >= from)
    .filter(o => !to || (o.תאריך_הזמנה ?? '').slice(0, 10) <= to)
    .filter(o => !onlyOpen || !invoiceByOrder.has(o.id))
    .sort((a, b) => (b.תאריך_הזמנה ?? '').localeCompare(a.תאריך_הזמנה ?? '')),
  [customer.הזמנות, from, to, onlyOpen, invoiceByOrder]);

  // Only orders that are on screen count, so a filter never hides a choice.
  const chosen = visible.filter(o => selected.has(o.id));
  const chosenInvoiced = chosen.filter(o => invoiceByOrder.has(o.id)).length;
  const allChosen = visible.length > 0 && chosen.length === visible.length;

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const post = async (path: string, body: object) => {
    const res = await fetch(`/api/customers/${customer.id}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'הפעולה נכשלה');
    return json;
  };

  const downloadSummary = async () => {
    setBusy('pdf');
    setError('');
    try {
      const { orders } = await post('orders-summary', { orderIds: chosen.map(o => o.id) }) as { orders: SummaryOrder[] };
      const [{ ordersSummaryBlocks, SUMMARY_CSS }, { buildBlocksPdf, downloadPdf }] = await Promise.all([
        import('@/lib/orders-summary'), import('@/lib/finance-export'),
      ]);
      const pdf = await buildBlocksPdf(
        ordersSummaryBlocks({ businessName: BUSINESS_NAME, customerName, customer, orders, showPrices }), SUMMARY_CSS);
      downloadPdf(pdf, `סיכום הזמנות ${customerName}`);
      toast.success('סיכום ההזמנות ירד למחשב');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הורדת הסיכום נכשלה');
    } finally { setBusy(null); }
  };

  const openPreview = async () => {
    setBusy('preview');
    setError('');
    try {
      const orderIds = chosen.map(o => o.id);
      setPreview({ ...(await post('combined-invoice', { orderIds, preview: true })), orderIds });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הכנת החשבונית נכשלה');
    } finally { setBusy(null); }
  };

  const issue = async () => {
    if (!preview) return;
    setBusy('issue');
    setError('');
    try {
      const json = await post('combined-invoice', { orderIds: preview.orderIds, expectedTotal: preview.total, notes });
      setIssued({ number: json.invoiceNumber, orderId: json.orderId });
      onIssued();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הפקת החשבונית נכשלה');
    } finally { setBusy(null); }
  };

  const close = () => { if (busy !== 'issue') onClose(); };
  const errorBox = error && (
    <p role="alert" className="rounded-lg px-3 py-2 text-sm" style={{ backgroundColor: '#FBF1EF', color: BRAND.danger }}>{error}</p>
  );

  if (issued) {
    return (
      <Modal open onClose={close} title="החשבונית הופקה" size="sm">
        <div className="space-y-4">
          <p className="text-sm" style={{ color: BRAND.textPrimary }}>
            חשבונית מס מספר <strong>{issued.number}</strong> הופקה ונרשמה בכל {preview?.orderIds.length} ההזמנות.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={() => { window.location.href = `/api/orders/${issued.orderId}/invoice.pdf`; }}>
              <Download className="h-4 w-4" /> הורדת החשבונית
            </Button>
            <Button size="lg" variant="outline" onClick={onClose}>סגירה</Button>
          </div>
        </div>
      </Modal>
    );
  }

  if (preview) {
    return (
      <Modal open onClose={close} title={`חשבונית מרוכזת — ${customerName}`} size="lg">
        <div className="space-y-4">
          <p className="text-sm" style={{ color: BRAND.textSecondary }}>
            תופק חשבונית מס אחת עבור {preview.orderIds.length} הזמנות. כך ייראה הפירוט:
          </p>
          <div className="rounded-xl border" style={{ borderColor: BRAND.border }}>
            {preview.lines.map((l, i) => (
              <div key={i} className="flex items-start justify-between gap-3 border-b px-3 py-2 text-sm last:border-b-0" style={{ borderColor: BRAND.borderLight, color: BRAND.textPrimary }}>
                <span className="min-w-0 break-words">{l.description}</span>
                <span className="flex-shrink-0 text-left">
                  <span className="block font-medium" dir="ltr">{formatCurrency(Math.round(l.price * l.quantity * 100) / 100)}</span>
                  <span className="block text-xs" style={{ color: BRAND.textSecondary }}>כמות: {l.quantity}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="space-y-1 text-sm" style={{ color: BRAND.textPrimary }}>
            {preview.vatType === 0 && (
              <>
                <div className="flex justify-between"><span>סה״כ לפני מע״מ</span><span dir="ltr">{formatCurrency(preview.linesTotal)}</span></div>
                <div className="flex justify-between"><span>מע״מ 18%</span><span dir="ltr">{formatCurrency(preview.vat)}</span></div>
              </>
            )}
            <div className="flex justify-between text-base font-bold">
              <span>סה״כ לתשלום{preview.vatType === 2 ? ' (פטור ממע״מ)' : ' כולל מע״מ'}</span>
              <span dir="ltr" style={{ color: BRAND.primary }}>{formatCurrency(preview.total)}</span>
            </div>
          </div>
          <Textarea label="הערה שתודפס על החשבונית (לא חובה)" rows={2} maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} />
          {errorBox}
          <div className="flex flex-wrap gap-2">
            <Button size="lg" loading={busy === 'issue'} onClick={issue}>הפקת חשבונית מס</Button>
            <Button size="lg" variant="outline" disabled={busy === 'issue'} onClick={() => { setPreview(null); setError(''); }}>חזרה לבחירה</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={close} title={`סיכום וחשבונית מרוכזת — ${customerName}`} size="lg">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Input label="מתאריך הזמנה" type="date" value={from} onChange={e => setFrom(e.target.value)} />
          <Input label="עד תאריך הזמנה" type="date" value={to} onChange={e => setTo(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-5">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm" style={{ color: BRAND.textPrimary }}>
            <input type="checkbox" className="h-4 w-4 accent-[#8B5E34]" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} />
            רק הזמנות שלא יצאה להן חשבונית
          </label>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-medium" style={{ color: BRAND.textPrimary }}>
            <input
              type="checkbox" className="h-4 w-4 accent-[#8B5E34]" checked={allChosen} disabled={visible.length === 0}
              onChange={() => setSelected(allChosen ? new Set() : new Set(visible.map(o => o.id)))}
            />
            בחירת הכול ({visible.length})
          </label>
        </div>

        <div className="max-h-[38dvh] overflow-y-auto rounded-xl border" style={{ borderColor: BRAND.border }}>
          {visible.length === 0 && <p className="py-8 text-center text-sm" style={{ color: BRAND.textSecondary }}>אין הזמנות שמתאימות לסינון</p>}
          {visible.map(o => (
            <label key={o.id} className="flex min-h-[48px] cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-[#FAF7F2]" style={{ borderColor: BRAND.borderLight }}>
              <input type="checkbox" className="h-4 w-4 flex-shrink-0 accent-[#8B5E34]" checked={selected.has(o.id)} onChange={() => toggle(o.id)} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium" style={{ color: BRAND.textPrimary }}>
                  {formatDate(o.תאריך_הזמנה)}{o.סוג_הזמנה === 'סאטמר' ? ' · סאטמר' : ''}
                </span>
                <span className="block text-xs" style={{ color: BRAND.textSecondary }}>
                  {o.מספר_הזמנה} · {invoiceByOrder.has(o.id) ? `יצאה חשבונית ${invoiceByOrder.get(o.id)}`.trim() : 'ללא חשבונית'} · תשלום: {o.סטטוס_תשלום}
                </span>
              </span>
              <span className="flex-shrink-0 text-sm font-semibold" dir="ltr" style={{ color: BRAND.textPrimary }}>{formatCurrency(o.סך_הכל_לתשלום)}</span>
            </label>
          ))}
        </div>

        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm" style={{ color: BRAND.textPrimary }}>
          <input type="checkbox" className="h-4 w-4 accent-[#8B5E34]" checked={showPrices} onChange={e => setShowPrices(e.target.checked)} />
          להציג מחירים בסיכום ההזמנות
        </label>
        {chosenInvoiced > 0 && (
          <p className="text-xs" style={{ color: BRAND.warning }}>
            ל-{chosenInvoiced} מההזמנות שנבחרו כבר יצאה חשבונית. אפשר להוריד סיכום, אבל לחשבונית מרוכזת יש להסיר אותן.
          </p>
        )}
        {chosen.length > MAX_COMBINED_ORDERS && (
          <p className="text-xs" style={{ color: BRAND.warning }}>אפשר להפיק חשבונית מרוכזת לעד {MAX_COMBINED_ORDERS} הזמנות.</p>
        )}
        {errorBox}
        <div className="flex flex-wrap gap-2">
          <Button size="lg" loading={busy === 'pdf'} disabled={chosen.length === 0 || busy !== null} onClick={downloadSummary}>
            <Download className="h-4 w-4" /> הורדת סיכום ({chosen.length})
          </Button>
          <Button
            size="lg" variant="outline" loading={busy === 'preview'}
            disabled={chosen.length === 0 || chosenInvoiced > 0 || chosen.length > MAX_COMBINED_ORDERS || busy !== null}
            onClick={openPreview}
          >
            <FileText className="h-4 w-4" /> חשבונית מרוכזת ({chosen.length})
          </Button>
        </div>
      </div>
    </Modal>
  );
}
