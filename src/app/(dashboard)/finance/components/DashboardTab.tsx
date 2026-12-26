'use client';

import { Fragment, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { ChevronDown, Coins, Scale, Target, TrendingUp, Wallet } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { HEBREW_MONTHS, VAT_RATE, monthKey, orderBasisDate, round2, summarize, type DateBasis, type Expense, type FinanceOrder } from '@/lib/finance';
import {
  breakEven, buildAssignmentMap, buildFinanceDashboard, type ExpenseAssignment, type ExpenseClass, type Figures,
} from '@/lib/finance-dashboard';
import { downloadElementPng, downloadExcel, type Cell } from '@/lib/finance-export';
import { C, EmptyNote, ExportButtons, ROW_CLS, StatCard, Td, Th, THEAD_STYLE, TOTAL_ROW_STYLE, money } from './shared';

// The daily / weekly collection view that used to sit on the main dashboard.
const PaidOrdersOverview = dynamic(
  () => import('../../dashboard/components/AnalyticsTabs').then(m => m.FinanceTab),
  { loading: () => <div className="flex justify-center py-10"><LoadingSpinner /></div> },
);

interface Line { key: keyof Figures; label: string; short: string; kind: 'income' | 'cost' | 'result'; cls?: ExpenseClass }
const LINES: Line[] = [
  { key: 'revenue', label: 'מחזור (ללא מע״מ)', short: 'מחזור', kind: 'income' },
  { key: 'cogs', label: 'עלויות מכר (חומרי גלם)', short: 'עלויות מכר', kind: 'cost', cls: 'cogs' },
  { key: 'gross', label: 'רווח גולמי', short: 'רווח גולמי', kind: 'result' },
  { key: 'operating', label: 'עלויות תפעול', short: 'עלויות תפעול', kind: 'cost', cls: 'operating' },
  { key: 'operatingProfit', label: 'רווח תפעולי', short: 'רווח תפעולי', kind: 'result' },
  { key: 'nationalInsurance', label: 'ביטוח לאומי', short: 'ביטוח לאומי', kind: 'cost', cls: 'national_insurance' },
  { key: 'incomeTax', label: 'מס הכנסה', short: 'מס הכנסה', kind: 'cost', cls: 'income_tax' },
  { key: 'loans', label: 'החזרי הלוואות', short: 'החזרי הלוואות', kind: 'cost', cls: 'loans' },
  { key: 'net', label: 'סה״כ רווח', short: 'סה״כ רווח', kind: 'result' },
];

const signed = (n: number) => `${n < 0 ? '−' : ''}${money(Math.abs(n))}`;
const lineColor = (l: Line, v: number) =>
  !v ? C.faint : l.kind === 'cost' ? C.text : v < 0 ? C.red : C.green;
const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 1000) / 10}%` : '—');

export default function DashboardTab({ orders, outsideOrders, expenses, assignments, assignmentsError, year, basis, expensesReady, onAssign }: {
  /** Business income only. */
  orders: FinanceOrder[];
  /** Courses / home income — not counted, only mentioned. */
  outsideOrders: FinanceOrder[];
  /** Business-box expenses of the year. */
  expenses: Expense[];
  assignments: ExpenseAssignment[];
  /** true when the saved assignments couldn't be loaded. */
  assignmentsError: boolean;
  year: number;
  basis: DateBasis;
  expensesReady: boolean;
  onAssign: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [month, setMonth] = useState<number | null>(null);
  const [openLine, setOpenLine] = useState<ExpenseClass | null>(null);
  const [showPaid, setShowPaid] = useState(false);

  const map = useMemo(() => buildAssignmentMap(assignments), [assignments]);
  const d = useMemo(() => buildFinanceDashboard(orders, expenses, map, year, basis), [orders, expenses, map, year, basis]);

  const f = month === null ? d.totals : d.months[month];
  const period = month === null ? `שנת ${year}` : `${HEBREW_MONTHS[month]} ${year}`;
  const be = breakEven(f, month === null ? d.average.months : 1);
  const monthlyRevenue = month === null ? d.avg.revenue : f.revenue;
  const gap = be.sales === null ? null : round2(be.sales - monthlyRevenue);
  const outside = summarize(month === null ? outsideOrders : outsideOrders.filter(o => orderBasisDate(o, basis)?.slice(0, 7) === monthKey(year, month))).pocket;
  const showAvg = month === null && d.average.months > 0;

  async function exportExcel() {
    const headers: Cell[] = LINES.map(l => l.label);
    const values = (x: Figures): Cell[] => LINES.map(l => x[l.key]);
    await downloadExcel(`דשבורד_פיננסים_${year}`, [
      {
        name: `דשבורד ${year}`,
        rows: [
          ['חודש', ...headers],
          ...d.months.map(m => [m.month, ...values(m)] as Cell[]),
          ['סה״כ שנתי', ...values(d.totals)],
          ...(d.average.months ? [[`ממוצע חודשי (${d.average.label})`, ...values(d.avg)] as Cell[]] : []),
        ],
      },
      {
        name: 'נקודת איזון',
        rows: [
          ['תקופה', period],
          ['הוצאות לחודש ללא עלויות מכר', be.fixed],
          ['אחוז רווח גולמי', be.margin === null ? '' : `${Math.round(be.margin * 1000) / 10}%`],
          ['נקודת איזון — מכירות לחודש לפני מע״מ', be.sales ?? 'לא ניתן לחשב'],
        ],
      },
    ]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="תקופה" value={month ?? 'all'} onChange={e => setMonth(e.target.value === 'all' ? null : Number(e.target.value))}
          className="h-11 sm:h-9 px-3 text-sm font-medium rounded-lg border border-[#E2D6C6] bg-white focus:outline-none focus:border-[#C9A46A]" style={{ color: C.text }}>
          <option value="all">כל השנה</option>
          {HEBREW_MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
        </select>
        <Button variant="outline" onClick={onAssign}>שיוך לדשבורד</Button>
      </div>

      {assignmentsError && (
        <div className="rounded-xl p-4 text-sm" style={{ backgroundColor: C.redBg, color: C.red }}>
          השיוכים השמורים לא נטענו, ולכן החלוקה בין עלויות מכר לתפעול אינה מדויקת כרגע. יש לרענן את הדף.
        </div>
      )}
      {!expensesReady && <EmptyNote>טבלת ההוצאות עדיין לא הופעלה — כרגע מוצג המחזור בלבד.</EmptyNote>}
      {!assignmentsError && f.unassigned.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm" style={{ backgroundColor: C.amberBg, color: C.text }}>
          <span className="flex-1 basis-56">
            {f.unassigned.length === 1 ? 'קטגוריה אחת עוד לא שויכה' : `${f.unassigned.length} קטגוריות עוד לא שויכו`} ונספרות בינתיים בעלויות תפעול: {f.unassigned.join(', ')}.
          </span>
          <Button onClick={onAssign}>לשיוך</Button>
        </div>
      )}

      <div ref={ref} className="space-y-5 bg-white sm:bg-transparent">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold" style={{ color: C.text }}>דשבורד — {period}</h2>
          <ExportButtons onExcel={exportExcel} onImage={() => ref.current ? downloadElementPng(ref.current, `דשבורד_פיננסים_${period}`) : undefined} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <StatCard label={`${month === null ? 'מחזור שנתי' : 'מחזור חודשי'} — ללא מע״מ`} value={money(f.revenue)} tone="green" icon={Wallet} />
          <StatCard label="רווח גולמי" value={signed(f.gross)} sub={`${pct(f.gross, f.revenue)} מהמחזור`} tone={f.gross < 0 ? 'red' : 'green'} icon={Coins} />
          <StatCard label="רווח תפעולי" value={signed(f.operatingProfit)} sub={`${pct(f.operatingProfit, f.revenue)} מהמחזור`} tone={f.operatingProfit < 0 ? 'red' : 'green'} icon={TrendingUp} />
          <StatCard label="סה״כ רווח" value={signed(f.net)} sub="אחרי ביטוח לאומי, מס הכנסה והלוואות" tone={f.net < 0 ? 'red' : 'green'} icon={Scale} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          <Card className="!p-0 overflow-hidden lg:col-span-2">
            <div className="overflow-x-auto" data-export-expand>
              <table className="w-full">
                <thead style={THEAD_STYLE}>
                  <tr><Th>סעיף</Th><Th>{month === null ? 'סה״כ שנתי' : 'סה״כ בחודש'}</Th>{showAvg && <Th>ממוצע לחודש</Th>}<Th>מהמחזור</Th></tr>
                </thead>
                <tbody>
                  {LINES.map(l => {
                    const items = l.cls ? f.breakdown[l.cls] : [];
                    const isOpen = !!l.cls && openLine === l.cls && items.length > 0;
                    const weight = l.kind === 'cost' ? '' : 'font-bold';
                    const label = l.kind === 'cost' ? `פחות ${l.label}` : l.label;
                    return (
                      <Fragment key={l.key}>
                        <tr style={l.key === 'net' ? TOTAL_ROW_STYLE : { borderTop: `1px solid ${C.border}`, backgroundColor: l.kind === 'result' ? C.soft : undefined }}>
                          <Td className={weight}>
                            {items.length > 0 ? (
                              <button className="inline-flex items-center gap-1.5 py-1" aria-expanded={isOpen} onClick={() => setOpenLine(isOpen ? null : l.cls!)}>
                                {label}
                                <ChevronDown size={14} data-export-hide style={{ color: C.gold, transform: isOpen ? 'rotate(180deg)' : undefined }} />
                              </button>
                            ) : label}
                          </Td>
                          <Td className={`tabular-nums ${weight}`} style={{ color: lineColor(l, f[l.key]) }}>{signed(f[l.key])}</Td>
                          {showAvg && <Td className={`tabular-nums ${weight}`} style={{ color: lineColor(l, d.avg[l.key]) }}>{signed(d.avg[l.key])}</Td>}
                          <Td className="tabular-nums" style={{ color: C.sub }}>{pct(f[l.key], f.revenue)}</Td>
                        </tr>
                        {isOpen && items.map(it => (
                          <tr key={it.name} style={{ backgroundColor: '#FBF6EE' }}>
                            <Td className="!py-1.5 !pr-8 text-xs" style={{ color: C.sub }}>{it.name} · {it.count} הוצאות</Td>
                            <Td className="!py-1.5 text-xs tabular-nums" style={{ color: C.sub }}>{signed(it.net)}</Td>
                            {showAvg && <Td className="!py-1.5" />}
                            <Td className="!py-1.5 text-xs tabular-nums" style={{ color: C.sub }}>{pct(it.net, f.revenue)}</Td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {outside > 0 && (
              <div className="px-5 py-3 text-xs" style={{ color: C.sub, borderTop: `1px solid ${C.border}` }}>
                לא כולל הכנסות של קורסים ובית בסך {money(outside)} לפני מע״מ.
              </div>
            )}
            {f.longTerm !== 0 && (
              <div className="px-5 py-3 text-xs" style={{ color: C.sub, borderTop: `1px solid ${C.border}` }}>
                לא כולל השקעות לטווח ארוך (ציוד) בסך {signed(f.longTerm)} לפני מע״מ.
              </div>
            )}
          </Card>

          <Card>
            <h3 className="flex items-center gap-2 text-sm font-semibold" style={{ color: C.text }}>
              <Target size={18} style={{ color: C.brand }} /> נקודת איזון
            </h3>
            {be.sales === null ? (
              <p className="text-sm mt-3" style={{ color: C.sub }}>
                {be.margin === null ? 'אין מחזור בתקופה הזו, ולכן אי אפשר לחשב.' : 'אין רווח גולמי בתקופה הזו: חומרי הגלם עלו לפחות כמו המכירות, ולכן אין סכום מכירות שמכסה את ההוצאות.'}
              </p>
            ) : (
              <div className="mt-3 space-y-3 text-sm" style={{ color: C.text }}>
                <div>
                  <div className="text-3xl font-bold tabular-nums" style={{ color: C.brand }}>{money(be.sales)}</div>
                  <div className="text-xs mt-1" style={{ color: C.sub }}>
                    מכירות לחודש לפני מע״מ כדי לכסות את כל ההוצאות ({money(round2(be.sales * (1 + VAT_RATE)))} כולל מע״מ)
                  </div>
                </div>
                <p style={{ color: C.sub }}>
                  {money(be.fixed)} הוצאות לחודש (תפעול, ביטוח לאומי, מס הכנסה והלוואות) ÷ {Math.round((be.margin ?? 0) * 1000) / 10}% רווח גולמי.
                </p>
                <p>
                  {month === null ? 'המחזור החודשי הממוצע' : 'המחזור בחודש הזה'}: <b>{money(monthlyRevenue)}</b>.{' '}
                  {gap !== null && gap > 0
                    ? <>חסרים <b style={{ color: C.red }}>{money(gap)}</b>.</>
                    : <>מעל נקודת האיזון ב־<b style={{ color: C.green }}>{money(Math.abs(gap ?? 0))}</b>.</>}
                </p>
                {be.operatingSales !== null && be.operatingSales !== be.sales && (
                  <p className="text-xs" style={{ color: C.sub }}>לכיסוי עלויות התפעול בלבד: {money(be.operatingSales)} לחודש.</p>
                )}
                {f.cogs <= 0 && <p className="text-xs" style={{ color: C.amber }}>אין עלויות מכר בתקופה הזו, ולכן נקודת האיזון נמוכה מהאמיתית.</p>}
              </div>
            )}
          </Card>
        </div>

        <Card className="!p-0 overflow-hidden">
          <h3 className="px-5 py-3 text-sm font-semibold" style={{ color: C.text }}>לפי חודש — {year}</h3>
          <div className="overflow-x-auto" data-export-expand>
            <table className="w-full">
              <thead style={THEAD_STYLE}><tr><Th>חודש</Th>{LINES.map(l => <Th key={l.key}>{l.short}</Th>)}</tr></thead>
              <tbody>
                {d.months.map((m, i) => (
                  <tr key={m.key} className={`${ROW_CLS} cursor-pointer hover:!bg-[#F8F0E3]`} onClick={() => setMonth(i)}
                    style={{ borderTop: `1px solid ${C.border}`, backgroundColor: month === i ? '#F8F0E3' : undefined }}>
                    <Td className="font-medium"><button onClick={() => setMonth(i)}>{m.month}</button></Td>
                    {LINES.map(l => (
                      <Td key={l.key} className={`tabular-nums ${l.kind === 'cost' ? '' : 'font-semibold'}`} style={{ color: lineColor(l, m[l.key]) }}>{signed(m[l.key])}</Td>
                    ))}
                  </tr>
                ))}
                <tr style={TOTAL_ROW_STYLE}>
                  <Td className="font-bold">סה״כ שנתי</Td>
                  {LINES.map(l => <Td key={l.key} className="font-bold tabular-nums" style={{ color: lineColor(l, d.totals[l.key]) }}>{signed(d.totals[l.key])}</Td>)}
                </tr>
                {d.average.months > 0 && (
                  <tr style={{ borderTop: `1px solid ${C.border}`, backgroundColor: '#FBF6EE' }}>
                    <Td className="font-semibold">ממוצע חודשי<div className="text-xs font-normal" style={{ color: C.sub }}>{d.average.label}</div></Td>
                    {LINES.map(l => <Td key={l.key} className="font-semibold tabular-nums" style={{ color: lineColor(l, d.avg[l.key]) }}>{signed(d.avg[l.key])}</Td>)}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3 text-xs" style={{ color: C.sub, borderTop: `1px solid ${C.border}` }}>
            כל הסכומים לפני מע״מ. מחזור = הזמנות והכנסות ידניות ללא דמי משלוח, כולל מה שטרם שולם. עלויות המכר הן ההוצאות ששויכו אליהן, לפי תאריך ההוצאה. הדשבורד הוא של העסק בלבד: הכנסות והוצאות של קורסים ובית לא נכללות.
          </div>
        </Card>
      </div>

      <Card className="!p-0 overflow-hidden">
        <button className="w-full flex items-center justify-between gap-3 px-5 py-4 text-right" aria-expanded={showPaid} onClick={() => setShowPaid(v => !v)}>
          <span>
            <span className="block text-sm font-semibold" style={{ color: C.text }}>גבייה יומית ושבועית</span>
            <span className="block text-xs mt-0.5" style={{ color: C.sub }}>התצוגה שהייתה בדשבורד הראשי: הזמנות ששולמו, לפי תאריך אספקה, כולל דמי משלוח. הסכומים שונים מהדשבורד שלמעלה.</span>
          </span>
          <ChevronDown size={18} style={{ color: C.gold, transform: showPaid ? 'rotate(180deg)' : undefined }} />
        </button>
        {showPaid && <div className="p-3 sm:p-5" style={{ borderTop: `1px solid ${C.border}` }}><PaidOrdersOverview onNavigate={p => router.push(p)} /></div>}
      </Card>
    </div>
  );
}
