'use client';

// One change for several orders: payment status, payment method, order status
// and "already invoiced in Morning". Only the fields that were picked change.
// Each order goes through the same PATCH as the order page, so stock and
// סאטמר side effects stay identical to editing the orders one by one.
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { BRAND } from '@/constants/theme';
import { useOptionList } from '@/hooks/useOptionList';
import type { Order } from '@/types/database';

interface Props {
  orders: Order[];
  onClose: () => void;
  /** Reload the data after something was saved. */
  onSaved: () => Promise<void> | void;
  /** Everything was saved with nothing left to report. */
  onDone: () => void;
}

const PAYMENT_STATUSES = ['ממתין', 'שולם', 'חלקי', 'בוטל', 'בארטר'];
const ORDER_STATUSES = ['חדשה', 'בהכנה', 'מוכנה למשלוח', 'נשלחה', 'הושלמה בהצלחה', 'בוטלה'];
const DOCUMENT_TYPES = [
  { value: 'tax_invoice', label: 'חשבונית מס' },
  { value: 'invoice_receipt', label: 'חשבונית מס קבלה' },
  { value: 'receipt', label: 'קבלה' },
];
const NO_CHANGE = 'ללא שינוי';

export function BulkOrdersEditModal({ orders, onClose, onSaved, onDone }: Props) {
  const { values: paymentMethods } = useOptionList('payment_methods');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [orderStatus, setOrderStatus] = useState('');
  const [documentType, setDocumentType] = useState('');
  const [documentNumber, setDocumentNumber] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [report, setReport] = useState<{ summary: string[]; problems: string[] } | null>(null);

  const saving = progress !== null;
  const hasFields = !!(paymentStatus || paymentMethod || orderStatus);
  // A draft has to be approved in its own screen (that is what takes stock out).
  const drafts = orders.filter(o => o.סטטוס_הזמנה === 'טיוטה');
  const editable = orders.filter(o => o.סטטוס_הזמנה !== 'טיוטה');

  const save = async () => {
    setProgress(0);
    const summary: string[] = [];
    const problems: string[] = drafts.map(o => `${o.מספר_הזמנה}: טיוטה, לא עודכנה`);
    try {
      // The invoice mark goes first: it skips cancelled orders, so it must
      // look at the status before this change.
      if (documentType) {
        try {
          const res = await fetch('/api/orders/bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'mark_manual_invoice', ids: editable.map(o => o.id), documentType, documentNumber }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json.error || 'סימון החשבוניות נכשל');
          summary.push(`סומן מסמך במורנינג ל-${json.marked} הזמנות`);
          for (const s of json.skipped as { number: string; reason: string }[]) problems.push(`${s.number}: ${s.reason}, לא סומן מסמך נוסף`);
        } catch (err) {
          problems.push(err instanceof Error ? err.message : 'סימון החשבוניות נכשל');
        }
      }

      if (hasFields) {
        let updated = 0;
        for (const [i, o] of editable.entries()) {
          const changes: Record<string, string> = {};
          if (paymentStatus && paymentStatus !== o.סטטוס_תשלום) changes.סטטוס_תשלום = paymentStatus;
          if (paymentMethod && paymentMethod !== o.אופן_תשלום) changes.אופן_תשלום = paymentMethod;
          if (orderStatus && orderStatus !== o.סטטוס_הזמנה) changes.סטטוס_הזמנה = orderStatus;
          try {
            if (Object.keys(changes).length > 0) {
              const res = await fetch(`/api/orders/${o.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(changes),
              });
              const json = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(json.error || 'העדכון נכשל');
            }
            updated++;
          } catch (err) {
            problems.push(`${o.מספר_הזמנה}: ${err instanceof Error ? err.message : 'העדכון נכשל'}`);
          }
          setProgress(i + 1);
        }
        summary.push(`עודכנו ${updated} מתוך ${orders.length} הזמנות`);
      }

      await onSaved();
      if (problems.length === 0) {
        toast.success(summary.join(' · '));
        onDone();
      } else {
        setReport({ summary, problems });
      }
    } catch {
      setReport({ summary, problems: [...problems, 'הנתונים לא התרעננו. יש לרענן את הדף.'] });
    } finally { setProgress(null); }
  };

  const close = () => { if (!saving) onClose(); };

  if (report) {
    return (
      <Modal open onClose={onDone} title="סיכום העדכון" size="md">
        <div className="space-y-4">
          {report.summary.map(line => <p key={line} className="text-sm font-medium" style={{ color: BRAND.textPrimary }}>{line}</p>)}
          <ul role="alert" className="max-h-[40dvh] space-y-1 overflow-y-auto rounded-lg px-3 py-2 text-sm" style={{ backgroundColor: '#FBF5E6', color: BRAND.warning }}>
            {report.problems.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
          <Button size="lg" onClick={onDone}>סגירה</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={close} title={`עדכון מרוכז: ${orders.length} הזמנות`} size="md">
      <div className="space-y-4">
        <p className="text-sm" style={{ color: BRAND.textSecondary }}>רק מה שייבחר כאן ישתנה, בכל ההזמנות שסומנו.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="סטטוס תשלום" value={paymentStatus} disabled={saving} onChange={e => setPaymentStatus(e.target.value)}>
            <option value="">{NO_CHANGE}</option>
            {PAYMENT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Select label="אמצעי תשלום" value={paymentMethod} disabled={saving} onChange={e => setPaymentMethod(e.target.value)}>
            <option value="">{NO_CHANGE}</option>
            {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
          </Select>
          <Select label="סטטוס הזמנה" value={orderStatus} disabled={saving} onChange={e => setOrderStatus(e.target.value)}>
            <option value="">{NO_CHANGE}</option>
            {ORDER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Select label="יצא מסמך במורנינג" value={documentType} disabled={saving} onChange={e => setDocumentType(e.target.value)}>
            <option value="">{NO_CHANGE}</option>
            {DOCUMENT_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
          </Select>
        </div>
        {documentType && (
          <div className="space-y-2">
            <Input label="מספר המסמך במורנינג (לא חובה)" maxLength={50} value={documentNumber} disabled={saving} onChange={e => setDocumentNumber(e.target.value)} />
            <p className="text-xs" style={{ color: BRAND.textSecondary }}>
              זהו סימון בלבד, לא מופק מסמך חדש. המספר יירשם בכל ההזמנות שסומנו, ולכן כדאי למלא אותו רק אם יצא מסמך אחד לכולן.
            </p>
          </div>
        )}
        {orderStatus === 'בוטלה' && (
          <p className="text-xs" style={{ color: BRAND.warning }}>ביטול ההזמנות יחזיר את הפריטים שלהן למלאי.</p>
        )}
        {drafts.length > 0 && (
          <p className="text-xs" style={{ color: BRAND.warning }}>{drafts.length} מההזמנות שסומנו הן טיוטות ולא יעודכנו.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="lg" loading={saving} disabled={saving || editable.length === 0 || !(hasFields || documentType)} onClick={save}>
            {saving && hasFields ? `מעדכן ${progress} מתוך ${editable.length}` : 'עדכון ההזמנות'}
          </Button>
          <Button size="lg" variant="outline" disabled={saving} onClick={close}>ביטול</Button>
        </div>
      </div>
    </Modal>
  );
}
