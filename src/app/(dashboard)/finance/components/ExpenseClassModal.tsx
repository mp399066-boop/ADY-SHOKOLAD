'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { expenseNet, expenseSupplierName, isLongTermExpense, round2, type Expense } from '@/lib/finance';
import {
  assignedClass, buildAssignmentMap, cleanName, suggestedClass, DASHBOARD_CATEGORIES, EXPENSE_CLASSES, EXPENSE_CLASS_LABEL, NO_SUPPLIER,
  type AssignmentKind, type ExpenseAssignment, type ExpenseClass,
} from '@/lib/finance-dashboard';
import { getDefaultValues, type OptionListRow } from '@/lib/option-lists';
import { C, money } from './shared';

export interface ClassFocus { category: string; supplier: string }

const selectCls = 'w-full sm:w-52 h-11 sm:h-9 px-2 text-sm rounded-lg border bg-white focus:outline-none focus:border-[#C9A46A]';

/** Sets, once, which dashboard class each expense category / supplier belongs to. */
export default function ExpenseClassModal({ open, focus, expenses, assignments, onClose, onChanged, onCategoriesAdded }: {
  open: boolean;
  /** Opened from one expense → show only its category and supplier. */
  focus: ClassFocus | null;
  /** Business expenses of the shown year. */
  expenses: Expense[];
  assignments: ExpenseAssignment[];
  onClose: () => void;
  onChanged: (kind: AssignmentKind, name: string, cls: ExpenseClass | null) => void;
  onCategoriesAdded: () => void;
}) {
  const [listed, setListed] = useState<OptionListRow[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const loadCategories = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/option-lists?list_key=expense_categories');
      const json = await res.json();
      if (res.ok) setListed(json.data ?? []);
    } catch {
      // The built-in category names stay in use.
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowAll(false);
    setSearch('');
    loadCategories();
  }, [open, loadCategories]);

  const map = useMemo(() => buildAssignmentMap(assignments), [assignments]);

  const rows = useMemo(() => {
    const sums = { category: new Map<string, number>(), supplier: new Map<string, number>() };
    const categoryOf = new Map<string, Set<string>>();
    for (const e of expenses) {
      if (isLongTermExpense(e)) continue;
      const cat = cleanName(e.קטגוריה);
      const sup = cleanName(expenseSupplierName(e));
      sums.category.set(cat, round2((sums.category.get(cat) ?? 0) + expenseNet(e)));
      if (sup === NO_SUPPLIER) continue;
      sums.supplier.set(sup, round2((sums.supplier.get(sup) ?? 0) + expenseNet(e)));
      categoryOf.set(sup, (categoryOf.get(sup) ?? new Set()).add(cat));
    }
    const names = listed ? listed.filter(r => r.is_active).map(r => r.value) : getDefaultValues('expense_categories');
    for (const n of names) if (!sums.category.has(cleanName(n))) sums.category.set(cleanName(n), 0);
    for (const a of assignments) if (!sums[a.kind].has(a.name)) sums[a.kind].set(a.name, 0);
    if (focus) {
      const cat = cleanName(focus.category);
      const sup = cleanName(focus.supplier);
      if (!sums.category.has(cat)) sums.category.set(cat, 0);
      if (sup !== NO_SUPPLIER && !sums.supplier.has(sup)) sums.supplier.set(sup, 0);
    }
    const sorted = (m: Map<string, number>) => [...m].map(([name, net]) => ({ name, net })).sort((a, b) => b.net - a.net || a.name.localeCompare(b.name, 'he'));
    return { category: sorted(sums.category), supplier: sorted(sums.supplier), categoryOf };
  }, [expenses, listed, assignments, focus]);

  const missing = listed ? DASHBOARD_CATEGORIES.filter(c => !listed.some(r => r.value === c)) : [];
  const focused = focus && !showAll ? focus : null;
  const q = search.trim();
  const visible = (kind: AssignmentKind) => rows[kind].filter(r =>
    (!focused || r.name === cleanName(focused[kind])) && (!q || r.name.includes(q)));

  async function assign(kind: AssignmentKind, name: string, value: string) {
    const cls = (value || null) as ExpenseClass | null;
    setSaving(`${kind}:${name}`);
    try {
      const res = await fetch('/api/finance/expense-classes', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, name, cls }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'שמירת השיוך נכשלה');
      onChanged(kind, name, cls);
      toast.success(cls ? `${name} ← ${EXPENSE_CLASS_LABEL[cls]}` : 'השיוך הוסר');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'שמירת השיוך נכשלה');
    } finally {
      setSaving(null);
    }
  }

  async function addMissing() {
    setAdding(true);
    try {
      for (const value of missing) {
        const res = await fetch('/api/admin/option-lists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ list_key: 'expense_categories', value }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok && res.status !== 409) throw new Error(json.error || 'הוספת הקטגוריות נכשלה');
      }
      toast.success('הקטגוריות נוספו');
      onCategoriesAdded();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'הוספת הקטגוריות נכשלה');
    } finally {
      await loadCategories();
      setAdding(false);
    }
  }

  function row(kind: AssignmentKind, { name, net }: { name: string; net: number }) {
    const current = assignedClass(map, kind, name);
    const guess = kind === 'category' ? suggestedClass(name) : null;
    const pending = kind === 'category' && !current && !guess;
    const empty = kind === 'supplier' ? 'לפי הקטגוריה' : guess ? `${EXPENSE_CLASS_LABEL[guess]} (ברירת מחדל)` : 'לא שויך (נספר בתפעול)';
    const cats = kind === 'supplier' ? [...(rows.categoryOf.get(name) ?? [])].join(', ') : '';
    return (
      <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5" style={{ borderTop: `1px solid ${C.border}` }}>
        <div className="min-w-0 flex-1 basis-40">
          <div className="text-sm font-medium break-words" style={{ color: C.text }}>{name}</div>
          {cats && <div className="text-xs" style={{ color: C.sub }}>{cats}</div>}
        </div>
        <div className="text-sm tabular-nums" style={{ color: net ? C.sub : C.faint }}>{money(net)}</div>
        <select className={selectCls} aria-label={`שיוך ${name}`} value={current ?? ''} disabled={saving === `${kind}:${name}`}
          style={{ borderColor: pending && net ? C.amber : C.border }} onChange={e => assign(kind, name, e.target.value)}>
          <option value="">{empty}</option>
          {EXPENSE_CLASSES.map(c => <option key={c} value={c}>{EXPENSE_CLASS_LABEL[c]}</option>)}
        </select>
      </li>
    );
  }

  const section = (kind: AssignmentKind, title: string, note: string) => {
    const list = visible(kind);
    if (focused && !list.length) return null;
    return (
      <section>
        <h3 className="text-sm font-semibold" style={{ color: C.text }}>{title}</h3>
        <p className="text-xs mt-0.5 mb-2" style={{ color: C.sub }}>{note}</p>
        <ul className="rounded-xl overflow-hidden" style={{ border: `1px solid ${C.border}`, borderTop: 0 }}>
          {list.map(r => row(kind, r))}
          {!list.length && <li className="px-3 py-4 text-sm text-center" style={{ color: C.sub, borderTop: `1px solid ${C.border}` }}>אין תוצאות</li>}
        </ul>
      </section>
    );
  };

  return (
    <Modal open={open} onClose={onClose} title="שיוך הוצאות לדשבורד" size="lg">
      <div className="space-y-5">
        <p className="text-sm" style={{ color: C.sub }}>
          השיוך נקבע פעם אחת וחל על כל ההוצאות — קיימות וחדשות, בכל חודש. הסכומים הם של השנה המוצגת, לפני מע״מ.
        </p>
        {missing.length > 0 && !focused && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm" style={{ backgroundColor: C.amberBg, color: C.text }}>
            <span className="flex-1 basis-56">ברשימת קטגוריות ההוצאה חסרות: {missing.join(', ')}.</span>
            <Button onClick={addMissing} loading={adding}>הוספת הקטגוריות</Button>
          </div>
        )}
        {!focused && (
          <input className="w-full h-11 sm:h-9 px-3 text-sm rounded-lg border border-[#E8DED2] focus:outline-none focus:border-[#C9A46A]"
            placeholder="חיפוש קטגוריה או ספק…" value={search} onChange={e => setSearch(e.target.value)} />
        )}
        {section('category', 'לפי קטגוריה', 'חל על כל ההוצאות בקטגוריה.')}
        {section('supplier', 'חריגים לפי ספק', 'רק אם הספק שייך למקום אחר מהקטגוריה שלו. השיוך לפי ספק גובר על הקטגוריה.')}
        {focused && (
          <button className="text-sm underline" style={{ color: C.brand }} onClick={() => setShowAll(true)}>הצגת כל הקטגוריות והספקים</button>
        )}
      </div>
    </Modal>
  );
}
