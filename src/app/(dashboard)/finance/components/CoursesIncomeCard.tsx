'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import type { Expense } from '@/lib/finance';
import { buildCoursesReport, COURSES_METHODS, COURSES_METHOD_LABEL, type CoursesColumn, type CoursesIncome, type CoursesMethod } from '@/lib/courses-income';
import { downloadExcel, type Cell } from '@/lib/finance-export';
import { C, ExportButtons, Td, Th, THEAD_STYLE, TOTAL_ROW_STYLE, money } from './shared';

const signed = (n: number) => `${n < 0 ? '−' : ''}${money(Math.abs(n))}`;
const STICKY = 'sticky right-0 z-[1]';

/** One typed amount; saved when leaving the field or pressing Enter. */
function AmountInput({ label, value, onSave }: { label: string; value: number; onSave: (n: number) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function commit() {
    if (draft === null) return;
    const n = Number(draft || 0);
    if (!Number.isFinite(n) || n < 0) {
      toast.error('יש להזין סכום חיובי');
      return;
    }
    if (n !== value) {
      setSaving(true);
      const ok = await onSave(n);
      setSaving(false);
      if (!ok) return; // keep what was typed, so it can be saved again
    }
    setDraft(null);
  }

  return (
    <input type="number" inputMode="decimal" min="0" step="0.01" aria-label={label} placeholder="0" disabled={saving}
      className="w-20 h-11 sm:h-9 px-2 text-sm text-right tabular-nums rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A] disabled:opacity-50"
      value={draft ?? (value || '')} onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

/** קופת קורסים: income typed by hand per month, against the courses expenses. */
export default function CoursesIncomeCard({ year, expenses }: { year: number; expenses: Expense[] }) {
  const [entries, setEntries] = useState<CoursesIncome[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    setEntries(null);
    try {
      const res = await fetch(`/api/finance/courses-income?year=${year}`);
      const json = await res.json();
      if (!res.ok) throw new Error('load failed');
      setEntries(json.data ?? []);
    } catch {
      setFailed(true);
    }
  }, [year]);
  useEffect(() => { load(); }, [load]);

  const report = useMemo(() => buildCoursesReport(entries ?? [], expenses, year), [entries, expenses, year]);
  const columns = [...report.months, report.total];

  async function save(month: string, method: CoursesMethod, amount: number): Promise<boolean> {
    try {
      const res = await fetch('/api/finance/courses-income', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, method, amount: amount || null }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'השמירה נכשלה');
      setEntries(prev => [...(prev ?? []).filter(e => e.month !== month || e.method !== method), ...(amount ? [{ month, method, amount }] : [])]);
      toast.success('נשמר');
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'השמירה נכשלה');
      return false;
    }
  }

  async function exportExcel() {
    const row = (label: string, get: (c: CoursesColumn) => number): Cell[] => [label, ...columns.map(get)];
    await downloadExcel(`קורסים_הכנסות_והוצאות_${year}`, [{
      name: `קורסים ${year}`,
      rows: [
        ['', ...columns.map(c => c.label)],
        ...COURSES_METHODS.map(m => row(`הכנסות ${COURSES_METHOD_LABEL[m]}`, c => c.byMethod[m])),
        row('סה״כ הכנסות', c => c.income),
        row('הוצאות (כולל מע״מ)', c => c.expenses),
        row('נשאר', c => c.result),
      ],
    }]);
  }

  const summaryRow = (label: string, get: (c: CoursesColumn) => number, color: (n: number) => string, total = false) => (
    <tr style={total ? TOTAL_ROW_STYLE : { borderTop: `1px solid ${C.border}`, backgroundColor: C.soft }}>
      <Td className={`${STICKY} font-semibold`} style={{ backgroundColor: total ? C.totalBg : C.soft }}>{label}</Td>
      {columns.map(c => <Td key={c.key} className="!px-2 font-semibold tabular-nums" style={{ color: get(c) ? color(get(c)) : C.faint }}>{signed(get(c))}</Td>)}
    </tr>
  );

  return (
    <Card className="!p-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3" style={{ borderBottom: `1px solid ${C.border}` }}>
        <div>
          <h2 className="text-base font-bold" style={{ color: C.text }}>הכנסות והוצאות של הקורסים — {year}</h2>
          <p className="text-xs mt-0.5" style={{ color: C.sub }}>מקלידים את הסכום שהתקבל בכל חודש, והוא נשמר לבד. לא נכנס לשום חישוב של העסק.</p>
        </div>
        {entries && <ExportButtons onExcel={exportExcel} />}
      </div>
      {failed ? (
        <div className="flex flex-wrap items-center gap-3 p-5 text-sm" style={{ color: C.red }}>
          הכנסות הקורסים לא נטענו.
          <Button variant="outline" onClick={load}>ניסיון נוסף</Button>
        </div>
      ) : !entries ? (
        <div className="p-5 text-sm" style={{ color: C.sub }}>טוען…</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead style={THEAD_STYLE}>
              <tr>
                <th className={`${STICKY} px-4 py-3`} style={THEAD_STYLE}><span className="sr-only">סעיף</span></th>
                {columns.map(c => <Th key={c.key} className="!px-2">{c.label}</Th>)}
              </tr>
            </thead>
            <tbody>
              {COURSES_METHODS.map(m => (
                <tr key={m} style={{ borderTop: `1px solid ${C.border}` }}>
                  <Td className={`${STICKY} font-medium`} style={{ backgroundColor: '#fff' }}>הכנסות {COURSES_METHOD_LABEL[m]}</Td>
                  {report.months.map(c => (
                    <Td key={c.key} className="!px-1 !py-1.5">
                      <AmountInput label={`הכנסות ${COURSES_METHOD_LABEL[m]} ${c.label}`} value={c.byMethod[m]} onSave={n => save(c.key, m, n)} />
                    </Td>
                  ))}
                  <Td className="!px-2 font-semibold tabular-nums" style={{ color: report.total.byMethod[m] ? C.text : C.faint }}>{money(report.total.byMethod[m])}</Td>
                </tr>
              ))}
              {summaryRow('סה״כ הכנסות', c => c.income, () => C.green)}
              {summaryRow('הוצאות (כולל מע״מ)', c => c.expenses, () => C.red)}
              {summaryRow('נשאר', c => c.result, n => (n < 0 ? C.red : C.green), true)}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
