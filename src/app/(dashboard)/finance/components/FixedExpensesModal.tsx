'use client';

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { fixedAmount, fixedTotal, type FixedExpense } from '@/lib/fixed-expenses';
import { C, money } from './shared';

interface Draft { id: number; name: string; group: string; amount: string; percent: string; active: boolean }
let nextId = 0;
const inputCls = 'w-full px-2 py-1.5 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A]';

/** Replaces the stored list; returns it as saved. */
export async function saveFixedExpenses(list: FixedExpense[]): Promise<FixedExpense[]> {
  const res = await fetch('/api/finance/fixed-expenses', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ list }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'השמירה נכשלה');
  return json.data;
}

/** Edits the whole list of fixed monthly expenses; saved together. */
export default function FixedExpensesModal({ open, list, credit, focusIndex, onClose, onSaved }: {
  open: boolean;
  /** Average monthly card sales, for rows that are a percent of them. */
  credit: number;
  /** Row to jump to; null = none. */
  focusIndex: number | null;
  list: FixedExpense[];
  onClose: () => void;
  onSaved: (list: FixedExpense[]) => void;
}) {
  const [rows, setRows] = useState<Draft[]>([]);
  const [saving, setSaving] = useState(false);
  const blank = (): Draft => ({ id: nextId++, name: '', group: '', amount: '', percent: '', active: true });
  const focusRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) setRows(list.length ? list.map(e => ({ ...e, id: nextId++, amount: e.amount == null ? '' : String(e.amount), percent: e.percent == null ? '' : String(e.percent) })) : [blank()]);
  }, [open, list]);
  useEffect(() => {
    if (!open || focusIndex == null) return;
    const t = setTimeout(() => { focusRef.current?.scrollIntoView({ block: 'center' }); focusRef.current?.select(); }, 60);
    return () => clearTimeout(t);
  }, [open, focusIndex]);

  const set = (id: number, patch: Partial<Draft>) => setRows(rs => rs.map(r => (r.id === id ? { ...r, ...patch } : r)));
  const filled = rows.filter(r => r.name.trim() || r.amount.trim() || r.percent.trim());
  const result: FixedExpense[] = filled.map(r => ({ name: r.name.trim(), group: r.group.trim(), amount: r.amount.trim() ? Number(r.amount) : null, percent: r.percent.trim() ? Number(r.percent) : null, active: r.active }));

  const save = async () => {
    if (result.some(r => !r.name)) { toast.error('חסר שם להוצאה'); return; }
    if (result.some(r => r.amount != null && !(r.amount >= 0))) { toast.error('יש סכום לא תקין'); return; }
    if (result.some(r => r.percent != null && !(r.percent > 0 && r.percent <= 100))) { toast.error('יש אחוז לא תקין'); return; }
    setSaving(true);
    try {
      const saved = await saveFixedExpenses(result);
      toast.success('ההוצאות הקבועות נשמרו');
      onSaved(saved);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'השמירה נכשלה');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={() => { if (!saving) onClose(); }} title="הוצאות קבועות לחודש" size="lg">
      <div className="space-y-4" dir="rtl">
        <p className="text-sm" style={{ color: C.sub }}>
          הסכומים לפני מע״מ, לחודש אחד. חומרי גלם לא נרשמים כאן — הם מחושבים לפי ההזמנות. הסרת ה-✓ משאירה את השורה ברשימה בלי לספור אותה.
        </p>
        <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: C.soft, color: C.sub }}>
          <b>% מהאשראי</b> — לעמלות סליקה: מחושב לבד לפי ממוצע התשלומים באשראי במערכת ({money(credit)} לחודש). אם ממלאים גם סכום, הוא עמלת המינימום.
        </p>
        <datalist id="fixed-groups">{[...new Set(rows.map(r => r.group).filter(Boolean))].map(g => <option key={g} value={g} />)}</datalist>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={r.id} className="flex flex-wrap sm:flex-nowrap items-center gap-2 pb-2 sm:pb-0 border-b sm:border-b-0" style={{ borderColor: C.border, opacity: r.active ? 1 : 0.55 }}>
              <input type="checkbox" checked={r.active} onChange={e => set(r.id, { active: e.target.checked })} aria-label={`לספור את ${r.name || `שורה ${i + 1}`}`} />
              <input ref={i === focusIndex ? focusRef : undefined} className={`${inputCls} flex-1 min-w-40`} value={r.name} maxLength={100} placeholder="שם ההוצאה" aria-label={`שם הוצאה ${i + 1}`} onChange={e => set(r.id, { name: e.target.value })} />
              <div className="w-24 shrink-0">
                <input className={`${inputCls} tabular-nums`} type="number" min={0} step="any" value={r.amount} placeholder={r.percent.trim() ? 'מינימום ₪' : '₪ לחודש'} aria-label={`סכום ${i + 1}`} onChange={e => set(r.id, { amount: e.target.value })} />
              </div>
              <div className="w-24 shrink-0" title={r.percent.trim() && Number(r.percent) > 0 ? `יוצא ${money(fixedAmount({ amount: Number(r.amount) || 0, percent: Number(r.percent) }, credit) ?? 0)} לחודש` : undefined}>
                <input className={`${inputCls} tabular-nums`} type="number" min={0} step="any" value={r.percent} placeholder="% מהאשראי" aria-label={`אחוז מהאשראי ${i + 1}`} onChange={e => set(r.id, { percent: e.target.value })} />
              </div>
              <div className="flex-1 sm:flex-none sm:w-36 min-w-32">
                <input className={inputCls} list="fixed-groups" value={r.group} maxLength={100} placeholder="כותרת (לא חובה)" aria-label={`כותרת ${i + 1}`} onChange={e => set(r.id, { group: e.target.value })} />
              </div>
              <button type="button" onClick={() => setRows(rs => rs.filter(x => x.id !== r.id))} aria-label={`הסרת ${r.name || `שורה ${i + 1}`}`} className="p-1.5 shrink-0" style={{ color: C.red }}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setRows(rs => [...rs, blank()])} className="text-sm font-medium underline" style={{ color: C.brand }}>+ הוספת הוצאה קבועה</button>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3" style={{ borderTop: `1px solid ${C.border}` }}>
          <span className="text-sm" style={{ color: C.text }}>סה״כ לחודש: <b className="tabular-nums">{money(fixedTotal(result.map(r => ({ ...r, amount: Number.isFinite(r.amount) ? r.amount : 0 })), credit))}</b></span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>ביטול</Button>
            <Button onClick={() => void save()} loading={saving}>שמירה</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
