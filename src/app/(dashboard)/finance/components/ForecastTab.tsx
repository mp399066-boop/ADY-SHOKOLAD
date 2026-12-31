'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { CalendarClock, Package, Receipt, TrendingDown } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { monthLabel, round2, todayJerusalem } from '@/lib/finance';
import { averagePurchases, defaultMonths, shiftMonth, type ForecastData, type OrdersCost } from '@/lib/finance-forecast';
import { downloadElementPng, downloadExcel, type Cell } from '@/lib/finance-export';
import { fixedAmount, fixedTotal, groupFixed, type FixedExpense } from '@/lib/fixed-expenses';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { IconEdit, IconTrash } from '@/components/icons';
import FixedExpensesModal, { saveFixedExpenses } from './FixedExpensesModal';
import { C, EmptyNote, ExportButtons, ROW_CLS, StatCard, Td, Th, THEAD_STYLE, TOTAL_ROW_STYLE, money } from './shared';

const MONTHS_AHEAD = 3;
type Mode = 'stock' | 'cost';
const MODES: { key: Mode; label: string }[] = [
  { key: 'stock', label: 'עם הזמנת מלאי' },
  { key: 'cost', label: 'בלי הזמנת מלאי — לפי עלות המוצרים' },
];
const qty = (n: number) => (Math.round(n * 100) / 100).toLocaleString('he-IL');

/** Expected expenses of a coming month: open orders + stock + the owner's fixed expenses. */
export default function ForecastTab() {
  const ref = useRef<HTMLDivElement>(null);
  const thisMonth = todayJerusalem().slice(0, 7);
  const [month, setMonth] = useState(() => shiftMonth(thisMonth, 1));
  const [data, setData] = useState<ForecastData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>('stock');
  /** Open editor; `row` = the list row to jump to. */
  const [editFixed, setEditFixed] = useState<{ row: number | null } | null>(null);
  const [toRemove, setToRemove] = useState<FixedExpense | null>(null);
  const [removing, setRemoving] = useState(false);
  const [withTopUp, setWithTopUp] = useState(true);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setData(null);
    setError(null);
    try {
      const res = await fetch(`/api/finance/forecast?month=${month}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'טעינת הצפי נכשלה');
      if (id !== request.current) return;
      setData(json);
      setChosen(new Set(defaultMonths(json.past)));
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : 'טעינת הצפי נכשלה');
    }
  }, [month]);
  useEffect(() => { void load(); }, [load]);

  const purchases = useMemo(() => averagePurchases(data?.past ?? [], chosen), [data, chosen]);

  const picker = (
    <select aria-label="חודש לצפי" value={month} onChange={e => setMonth(e.target.value)}
      className="h-11 sm:h-9 px-3 text-sm font-medium rounded-lg border border-[#E2D6C6] bg-white focus:outline-none focus:border-[#C9A46A]" style={{ color: C.text }}>
      {Array.from({ length: MONTHS_AHEAD }, (_, i) => shiftMonth(thisMonth, i + 1)).map(k => <option key={k} value={k}>{monthLabel(k)}</option>)}
    </select>
  );
  if (error) {
    return (
      <div className="space-y-4">
        {picker}
        <div className="flex flex-wrap items-center gap-3 rounded-xl p-4 text-sm" style={{ backgroundColor: C.redBg, color: C.red }}>
          {error} <Button size="sm" variant="outline" onClick={() => void load()}>ניסיון נוסף</Button>
        </div>
      </div>
    );
  }
  if (!data) return <div className="space-y-4">{picker}<div className="flex justify-center py-16"><LoadingSpinner /></div></div>;

  const m = data.materials;
  const byCost = data.byCost;
  const isCost = mode === 'cost';
  const topUp = withTopUp ? m.topUpCost : 0;
  const toBuy = round2(m.ordersCost + topUp);
  const materials = isCost ? byCost.total : toBuy;
  const orderCount = isCost ? data.orders.all : data.orders.target;
  const { noCost, unpriced } = isCost ? byCost : m;
  const fixedList = data.fixed;
  const credit = data.credit.average;
  const fixed = fixedTotal(fixedList, credit);
  const missingFixed = fixedList.filter(e => e.active && fixedAmount(e, credit) == null);
  const setFixed = (list: FixedExpense[]) => setData(d => (d ? { ...d, fixed: list } : d));
  const removeFixed = async () => {
    setRemoving(true);
    try {
      setFixed(await saveFixedExpenses(fixedList.filter(e => e !== toRemove)));
      setToRemove(null);
      toast.success('ההוצאה הוסרה מהרשימה');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'המחיקה נכשלה');
    } finally {
      setRemoving(false);
    }
  };
  const total = round2(materials + fixed);
  // New orders keep coming in, so a usual month's purchases are shown beside it.
  const usual = round2(Math.max(materials, purchases) + fixed);
  const label = monthLabel(data.month);
  const rows = m.rows.filter(r => r.needed > 0 || (withTopUp && r.topUp > 0));

  async function exportExcel() {
    await downloadExcel(`צפי_הוצאות_${month}`, [
      {
        name: 'צפי',
        rows: [
          [`צפי הוצאות — ${label} (לפני מע״מ)`, 'סכום'],
          ['אופן החישוב', MODES.find(x => x.key === mode)!.label],
          [isCost ? 'עלות חומרי הגלם של המוצרים שהוזמנו' : 'חומרי גלם לקנות להזמנות שנרשמו', isCost ? byCost.total : m.ordersCost],
          ...(!isCost && withTopUp ? [['השלמת מלאי למינימום', m.topUpCost] as Cell[]] : []),
          ...fixedList.filter(e => e.active).map(e => [e.group ? `${e.group} — ${e.name}` : e.name, fixedAmount(e, credit) ?? 'חסר סכום'] as Cell[]),
          ['סה״כ הוצאות קבועות', fixed],
          ['סה״כ לפי ההזמנות שנרשמו', total],
          ['סה״כ בחודש רגיל', usual],
        ],
      },
      isCost ? {
        name: 'מוצרים שהוזמנו',
        rows: [
          ['מוצר', 'כמות', 'עלות חומרים ליחידה לפני מע״מ', 'עלות'],
          ...byCost.rows.map(r => [r.name, round2(r.qty), round2(r.unitCost), r.cost] as Cell[]),
          ['סה״כ', '', '', byCost.total],
        ],
      } : {
        name: 'חומרי גלם',
        rows: [
          ['חומר גלם', 'יחידה', 'צריך להזמנות', 'יש במלאי', 'לקנות להזמנות', 'השלמה למינימום', 'מחיר ליחידה לפני מע״מ', 'עלות'],
          ...rows.map(r => [r.name, r.unit, round2(r.needed), round2(r.available), round2(r.buy), withTopUp ? round2(r.topUp) : 0, r.price, round2(r.cost + (withTopUp ? r.topUpCost : 0))] as Cell[]),
        ],
      },
    ]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        {picker}
        <div className="flex flex-wrap gap-1 p-1 rounded-xl" style={{ backgroundColor: '#F0EAE0' }} role="group" aria-label="אופן החישוב">
          {MODES.map(x => (
            <button key={x.key} type="button" aria-pressed={mode === x.key} onClick={() => setMode(x.key)}
              className="px-3 py-1.5 text-sm rounded-lg"
              style={mode === x.key ? { backgroundColor: '#fff', color: C.text, fontWeight: 600, boxShadow: '0 1px 4px rgba(58,38,24,0.12)' } : { color: C.sub }}>
              {x.label}
            </button>
          ))}
        </div>
        {!isCost && (
          <label className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: C.text }}>
            <input type="checkbox" checked={withTopUp} onChange={e => setWithTopUp(e.target.checked)} />
            לכלול השלמת מלאי למינימום
          </label>
        )}
      </div>

      <div className="rounded-xl px-4 py-3 text-sm" style={{ backgroundColor: C.amberBg, color: C.text }}>
        {orderCount === 0 ? `עוד לא נרשמו הזמנות${isCost ? '' : ' פתוחות'} ל${label}.`
          : orderCount === 1 ? `ל${label} רשומה כרגע הזמנה${isCost ? '' : ' פתוחה'} אחת.`
            : `ל${label} רשומות כרגע ${orderCount} הזמנות${isCost ? '' : ' פתוחות'}.`}
        {' '}הצפי מתעדכן עם כל הזמנה שנכנסת. עד אז, &quot;חודש רגיל&quot; נותן תמונה קרובה יותר.
      </div>

      <div ref={ref} className="space-y-5 bg-white sm:bg-transparent">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold" style={{ color: C.text }}>צפי הוצאות — {label} <span className="text-xs font-normal" style={{ color: C.sub }}>(לפני מע״מ)</span></h2>
          <ExportButtons onExcel={exportExcel} onImage={() => ref.current ? downloadElementPng(ref.current, `צפי_הוצאות_${month}`) : undefined} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <StatCard label="צפי לפי ההזמנות שנרשמו" value={money(total)} sub={isCost ? 'עלות המוצרים + הוצאות קבועות' : 'קניית חומרי גלם + הוצאות קבועות'} tone="red" icon={TrendingDown} />
          <StatCard label="צפי לחודש רגיל" value={money(usual)} sub={`חומרי גלם ${money(Math.max(materials, purchases))} + הוצאות קבועות`} tone="amber" icon={CalendarClock} />
          {isCost
            ? <StatCard label="עלות חומרי הגלם במוצרים שהוזמנו" value={money(materials)} sub={`לעומת ${money(toBuy)} שצריך לקנות בפועל`} icon={Package} />
            : <StatCard label="חומרי גלם לקנות" value={money(materials)} sub={withTopUp ? `${money(m.ordersCost)} להזמנות · ${money(m.topUpCost)} השלמת מלאי` : 'להזמנות שנרשמו'} icon={Package} />}
          <StatCard label="הוצאות קבועות" value={money(fixed)} sub={missingFixed.length ? `חסר סכום: ${missingFixed.map(e => e.name).join(', ')}` : 'לפי הרשימה שלך'} icon={Receipt} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-5 items-start">
          {isCost ? <OrderedProducts data={byCost} label={label} /> : (
          <Card className="!p-0 overflow-hidden lg:col-span-3">
            <div className="px-5 py-3" style={{ borderBottom: `1px solid ${C.border}` }}>
              <h3 className="text-sm font-semibold" style={{ color: C.text }}>חומרי גלם — לפי הזמנות ומלאי</h3>
              <p className="text-xs mt-0.5" style={{ color: C.sub }}>
                מוצרים מוכנים שבמלאי יורדים קודם, ואחריהם חומרי הגלם שיש.
                {data.orders.before > 0 && ` הזמנות פתוחות שיוצאות לפני ${label} (${data.orders.before}) כבר ירדו מהמלאי.`}
              </p>
            </div>
            {rows.length === 0 ? <div className="p-4"><EmptyNote>אין כרגע חומרי גלם שצריך לקנות.</EmptyNote></div> : (
              <div className="overflow-auto" style={{ maxHeight: 520 }} data-export-expand>
                <table className="w-full">
                  <thead className="sticky top-0" style={THEAD_STYLE}>
                    <tr><Th>חומר גלם</Th><Th>צריך</Th><Th>יש במלאי</Th><Th>לקנות</Th><Th>עלות</Th></tr>
                  </thead>
                  <tbody>
                    {rows.map(r => {
                      const extra = withTopUp ? r.topUp : 0;
                      const cost = r.cost + (withTopUp ? r.topUpCost : 0);
                      return (
                        <tr key={r.id} className={ROW_CLS} style={{ borderTop: `1px solid ${C.border}` }}>
                          <Td className="font-medium">{r.name}</Td>
                          <Td className="tabular-nums">{qty(r.needed)} {r.unit}</Td>
                          <Td className="tabular-nums" style={{ color: C.sub }}>{qty(r.available)}</Td>
                          <Td className="font-semibold tabular-nums" style={{ color: r.buy + extra > 0 ? C.red : C.green }}>
                            {r.buy + extra > 0 ? qty(r.buy + extra) : 'יש מספיק'}
                            {extra > 0 && <span className="block text-[11px] font-normal" style={{ color: C.sub }}>{r.buy > 0 ? `מתוכם ${qty(extra)} להשלמת מלאי` : 'השלמת מלאי'}</span>}
                          </Td>
                          <Td className="tabular-nums">{r.buy + extra > 0 && !r.price ? '—' : money(cost)}</Td>
                        </tr>
                      );
                    })}
                    {m.estimated > 0 && (
                      <tr style={{ borderTop: `1px solid ${C.border}` }}>
                        <Td className="font-medium">מוצרים עם עלות ידנית ומארזים בלי בחירת סוגים</Td><Td /><Td /><Td style={{ color: C.sub }}>הערכה</Td>
                        <Td className="tabular-nums">{money(m.estimated)}</Td>
                      </tr>
                    )}
                    <tr style={TOTAL_ROW_STYLE}><Td className="font-bold">סה״כ</Td><Td /><Td /><Td /><Td className="font-bold tabular-nums">{money(materials)}</Td></tr>
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          )}

          <div className="space-y-5 lg:col-span-2">
            <Card className="!p-0 overflow-hidden">
              <div className="px-5 py-3 flex items-center justify-between gap-2" style={{ borderBottom: `1px solid ${C.border}` }}>
                <h3 className="text-sm font-semibold" style={{ color: C.text }}>הוצאות קבועות לחודש</h3>
                <span data-export-hide><Button size="sm" variant="outline" onClick={() => setEditFixed({ row: null })}>עריכת הרשימה</Button></span>
              </div>
              {data.fixed.length === 0 ? <div className="p-4"><EmptyNote>עוד לא הוזנו הוצאות קבועות. אפשר להוסיף אותן ב&quot;עריכת הרשימה&quot;.</EmptyNote></div> : (
                <table className="w-full">
                  <tbody>
                    {groupFixed(data.fixed).map(g => (
                      <Fragment key={g.group}>
                        {g.group && (
                          <tr style={{ borderTop: `1px solid ${C.border}`, backgroundColor: C.soft }}>
                            <Td className="font-semibold">{g.group}</Td><Td className="tabular-nums" style={{ color: C.sub }}>{money(fixedTotal(g.items, credit))}</Td><Td />
                          </tr>
                        )}
                        {g.items.map((e, i) => (
                          <tr key={i} style={{ borderTop: `1px solid ${C.border}`, opacity: e.active ? 1 : 0.5 }}>
                            <Td className={g.group ? '!whitespace-normal !pr-8' : '!whitespace-normal font-medium'}>{e.name}{!e.active && ' (לא נספר)'}
                              {e.percent != null && <span className="block text-[11px] font-normal" style={{ color: C.sub }}>{e.percent}% מהאשראי{e.amount ? `, מינימום ${money(e.amount)}` : ''}</span>}
                            </Td>
                            <Td className="tabular-nums" style={fixedAmount(e, credit) == null ? { color: C.amber } : undefined}>
                              {fixedAmount(e, credit) == null
                                ? <button type="button" className="underline decoration-dotted underline-offset-4" onClick={() => setEditFixed({ row: fixedList.indexOf(e) })}>למילוי סכום</button>
                                : money(fixedAmount(e, credit)!)}
                            </Td>
                            <Td className="!px-2">
                              <span className="flex gap-1" data-export-hide>
                                <button type="button" title="עריכה" aria-label={`עריכת ${e.name}`} onClick={() => setEditFixed({ row: fixedList.indexOf(e) })} className="p-1" style={{ color: C.brand }}><IconEdit className="w-3.5 h-3.5" /></button>
                                <button type="button" title="מחיקה" aria-label={`מחיקת ${e.name}`} onClick={() => setToRemove(e)} className="p-1" style={{ color: C.red }}><IconTrash className="w-3.5 h-3.5" /></button>
                              </span>
                            </Td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                    <tr style={TOTAL_ROW_STYLE}><Td className="font-bold">סה״כ</Td><Td className="font-bold tabular-nums">{money(fixed)}</Td><Td /></tr>
                  </tbody>
                </table>
              )}
              {fixedList.some(e => e.percent != null) && (
                <p className="px-5 py-3 text-xs" style={{ color: C.sub, borderTop: `1px solid ${C.border}` }}>
                  העמלות באחוזים לפי ממוצע של {money(credit)} באשראי לחודש ({data.credit.months.map(x => `${monthLabel(x.key)}: ${money(x.amount)}`).join(' · ')}). נספרות הזמנות ששולמו באשראי, כולל מע״מ ומשלוח, בלי קורסים ובית.
                </p>
              )}
            </Card>

            <Card className="!p-0 overflow-hidden">
              <div className="px-5 py-3 space-y-2">
                <h3 className="text-sm font-semibold" style={{ color: C.text }}>קניות חומרי גלם בחודש רגיל: {money(purchases)}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {data.past.map(p => {
                    const on = chosen.has(p.key);
                    return (
                      <button key={p.key} type="button" aria-pressed={on} disabled={p.spent <= 0}
                        onClick={() => setChosen(prev => { const n = new Set(prev); if (on) n.delete(p.key); else n.add(p.key); return n; })}
                        className="px-2 py-1 rounded-lg text-xs tabular-nums disabled:opacity-40"
                        style={{ border: `1px solid ${on ? C.gold : C.border}`, backgroundColor: on ? '#FBF0E4' : '#fff', color: on ? C.brand : C.sub }}>
                        {on ? '✓ ' : ''}{monthLabel(p.key)} · {money(p.cogs)}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs" style={{ color: C.sub }}>
                  ממוצע החודשים המסומנים, משמש רק ל&quot;צפי לחודש רגיל&quot;. לחיצה מוסיפה או מסירה חודש. חודש שחסרות בו הוצאות לא מסומן מראש.
                </p>
              </div>
            </Card>
          </div>
        </div>

        {(noCost.length > 0 || unpriced.length > 0) && (
          <div className="rounded-xl px-4 py-3 text-sm space-y-1" style={{ backgroundColor: C.amberBg, color: C.text }}>
            <p className="font-semibold">לא נכלל בצפי כי חסרים נתונים:</p>
            {noCost.length > 0 && <p>מוצרים בלי מתכון או עלות: {noCost.map(x => `${x.name} (${qty(x.qty)})`).join(', ')}</p>}
            {unpriced.length > 0 && <p>חומרי גלם: {unpriced.map(x => `${x.name} — ${x.reason}`).join(', ')}</p>}
          </div>
        )}
      </div>

      <FixedExpensesModal open={!!editFixed} list={data.fixed} credit={credit} focusIndex={editFixed?.row ?? null} onClose={() => setEditFixed(null)}
        onSaved={list => { setFixed(list); setEditFixed(null); }} />
      <ConfirmModal open={!!toRemove} title="מחיקת הוצאה קבועה" description={`למחוק את "${toRemove?.name ?? ''}" מהרשימה?`} confirmLabel="מחיקה"
        loading={removing} onConfirm={() => void removeFixed()} onClose={() => setToRemove(null)} />
    </div>
  );
}

/** The month's ordered products and what their raw materials cost, whatever is in stock. */
function OrderedProducts({ data, label }: { data: OrdersCost; label: string }) {
  return (
    <Card className="!p-0 overflow-hidden lg:col-span-3">
      <div className="px-5 py-3" style={{ borderBottom: `1px solid ${C.border}` }}>
        <h3 className="text-sm font-semibold" style={{ color: C.text }}>המוצרים שהוזמנו ל{label} — לפי עלות</h3>
        <p className="text-xs mt-0.5" style={{ color: C.sub }}>
          כל המוצרים שבהזמנות, גם אם הם או חומרי הגלם שלהם כבר במלאי. חומרי גלם בלבד — שכר העבודה נמצא בהוצאות הקבועות.
        </p>
      </div>
      {data.rows.length === 0 ? <div className="p-4"><EmptyNote>אין מוצרים עם עלות בהזמנות של החודש.</EmptyNote></div> : (
        <div className="overflow-auto" style={{ maxHeight: 520 }} data-export-expand>
          <table className="w-full">
            <thead className="sticky top-0" style={THEAD_STYLE}><tr><Th>מוצר</Th><Th>כמות</Th><Th>עלות חומרים ליחידה</Th><Th>עלות</Th></tr></thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i} className={ROW_CLS} style={{ borderTop: `1px solid ${C.border}` }}>
                  <Td className="font-medium">{r.name}</Td>
                  <Td className="tabular-nums">{qty(r.qty)}</Td>
                  <Td className="tabular-nums" style={{ color: C.sub }}>{money(r.unitCost)}</Td>
                  <Td className="font-semibold tabular-nums">{money(r.cost)}</Td>
                </tr>
              ))}
              <tr style={TOTAL_ROW_STYLE}><Td className="font-bold">סה״כ</Td><Td /><Td /><Td className="font-bold tabular-nums">{money(data.total)}</Td></tr>
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
