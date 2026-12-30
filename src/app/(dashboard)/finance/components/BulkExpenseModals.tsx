'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useOptionList } from '@/hooks/useOptionList';
import { expenseSupplierName, round2, type Expense } from '@/lib/finance';
import { fmtDate } from '@/lib/finance-export';
import { MORNING_SOURCE } from '@/lib/morning-expenses';
import type { SupplierOption } from './ExpenseFormModal';
import { C, money } from './shared';

const selectCls = 'w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A]';
const KEEP = '';
const OTHER = '__other__';

async function postBulk(body: object): Promise<number> {
  const res = await fetch('/api/finance/expenses/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'הפעולה נכשלה');
  return json.count ?? 0;
}

interface Props {
  open: boolean;
  expenses: Expense[];
  onClose: () => void;
  onDone: () => void;
}

function Picker({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium" style={{ color: C.sub }}>{label}</span>
      <select className={selectCls} value={value} onChange={e => onChange(e.target.value)}
        style={value !== KEEP ? { borderColor: C.gold, backgroundColor: '#FBF6EE' } : undefined}>
        <option value={KEEP}>— ללא שינוי —</option>
        {children}
      </select>
    </label>
  );
}

/** Changes the chosen fields on every selected expense; the rest stay as they are. */
export function BulkEditExpensesModal({ open, expenses, suppliers, longTermReady, onClose, onDone }: Props & {
  suppliers: SupplierOption[];
  longTermReady: boolean;
}) {
  const { values: categories } = useOptionList('expense_categories');
  const { values: paymentMethods } = useOptionList('payment_methods');
  const [category, setCategory] = useState(KEEP);
  const [supplier, setSupplier] = useState(KEEP);
  const [payee, setPayee] = useState('');
  const [method, setMethod] = useState(KEEP);
  const [vat, setVat] = useState(KEEP);
  const [longTerm, setLongTerm] = useState(KEEP);
  const [date, setDate] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    [setCategory, setSupplier, setMethod, setVat, setLongTerm, setPayee, setDate, setDescription, setNotes].forEach(set => set(''));
  }, [open]);

  const save = async () => {
    if (supplier === OTHER && !payee.trim()) { toast.error('יש להזין את שם המקבל'); return; }
    const changes = {
      ...(category ? { קטגוריה: category } : {}),
      ...(supplier === OTHER ? { שם_ספק: payee.trim() } : supplier ? { ספק_id: supplier } : {}),
      ...(method ? { אמצעי_תשלום: method } : {}),
      ...(vat ? { מעמ: vat } : {}),
      ...(longTerm ? { השקעה_לטווח_ארוך: longTerm === 'yes' } : {}),
      ...(date ? { תאריך: date } : {}),
      ...(description.trim() ? { תיאור: description.trim() } : {}),
      ...(notes.trim() ? { הערות: notes.trim() } : {}),
    };
    if (!Object.keys(changes).length) { toast.error('לא נבחר שום שינוי'); return; }
    setSaving(true);
    try {
      const count = await postBulk({ action: 'update', ids: expenses.map(e => e.id), changes });
      toast.success(`${count} הוצאות עודכנו`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'העדכון נכשל');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={() => { if (!saving) onClose(); }} title={`עריכת ${expenses.length} הוצאות יחד`} size="lg">
      <div className="space-y-4" dir="rtl">
        <p className="text-sm" style={{ color: C.sub }}>רק מה שתמלאי כאן ישתנה בכל ההוצאות שנבחרו. הסכומים לא משתנים.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Picker label="קטגוריה" value={category} onChange={setCategory}>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </Picker>
          <Picker label="אמצעי תשלום" value={method} onChange={setMethod}>
            {paymentMethods.map(p => <option key={p} value={p}>{p}</option>)}
          </Picker>
          <Picker label="ספק" value={supplier} onChange={setSupplier}>
            <option value={OTHER}>שם אחר (לא מהרשימה)…</option>
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.שם_ספק}</option>)}
          </Picker>
          {supplier === OTHER
            ? <Input label="שם המקבל" value={payee} onChange={e => setPayee(e.target.value)} maxLength={200} />
            : <div className="hidden sm:block" />}
          <Picker label="מע״מ" value={vat} onChange={setVat}>
            <option value="included">הסכום כולל מע״מ 18%</option>
            <option value="none">ללא מע״מ</option>
          </Picker>
          {longTermReady && (
            <Picker label="סוג הוצאה" value={longTerm} onChange={setLongTerm}>
              <option value="no">הוצאה שוטפת</option>
              <option value="yes">השקעה לטווח ארוך</option>
            </Picker>
          )}
          <Input label="תאריך (ריק = ללא שינוי)" type="date" value={date} onChange={e => setDate(e.target.value)} />
          <Input label="תיאור (ריק = ללא שינוי)" value={description} onChange={e => setDescription(e.target.value)} maxLength={500} />
          <div className="sm:col-span-2">
            <Input label="הערות (ריק = ללא שינוי, אחרת מחליף את הקיים)" value={notes} onChange={e => setNotes(e.target.value)} maxLength={1000} />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>ביטול</Button>
          <Button onClick={() => void save()} loading={saving}>עדכון {expenses.length} הוצאות</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Lists what is about to be deleted, with the total. */
export function BulkDeleteExpensesModal({ open, expenses, onClose, onDone }: Props) {
  const [deleting, setDeleting] = useState(false);
  const fromMorning = expenses.filter(e => e.מקור === MORNING_SOURCE).length;

  const remove = async () => {
    setDeleting(true);
    try {
      const count = await postBulk({ action: 'delete', ids: expenses.map(e => e.id) });
      toast.success(`${count} הוצאות נמחקו`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'המחיקה נכשלה');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal open={open} onClose={() => { if (!deleting) onClose(); }} title={`מחיקת ${expenses.length} הוצאות`} size="md">
      <div className="space-y-4" dir="rtl">
        <ul className="max-h-56 overflow-y-auto text-xs px-3 py-2 rounded-lg space-y-1" style={{ backgroundColor: C.soft, color: C.text, border: `1px solid ${C.border}` }}>
          {expenses.map(e => (
            <li key={e.id} className="flex justify-between gap-3">
              <span className="truncate">{fmtDate(e.תאריך)} · {expenseSupplierName(e)} · {e.קטגוריה}</span>
              <span className="tabular-nums shrink-0">{money(Number(e.סכום))}</span>
            </li>
          ))}
        </ul>
        <p className="text-sm" style={{ color: C.text }}>
          סה״כ <b>{money(round2(expenses.reduce((t, e) => t + Number(e.סכום), 0)))}</b> כולל מע״מ. אי אפשר לבטל מחיקה.
        </p>
        {fromMorning > 0 && (
          <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: C.amberBg, color: C.amber }}>
            {fromMorning === 1 ? 'אחת מהן הגיעה' : `${fromMorning} מהן הגיעו`} מסנכרון מורנינג. בסנכרון הבא של אותם תאריכים הן יחזרו, אלא אם יימחקו גם במורנינג.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={deleting}>ביטול</Button>
          <Button variant="danger" onClick={() => void remove()} loading={deleting}>מחיקה</Button>
        </div>
      </div>
    </Modal>
  );
}
