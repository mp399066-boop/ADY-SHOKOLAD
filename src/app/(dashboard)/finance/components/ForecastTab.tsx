'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Package, Receipt, TrendingDown } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { monthLabel, round2, todayJerusalem } from '@/lib/finance';
import { averageMonths, defaultMonths, shiftMonth, type ForecastData } from '@/lib/finance-forecast';
import { downloadElementPng, downloadExcel, type Cell } from '@/lib/finance-export';
import { C, EmptyNote, ExportButtons, ROW_CLS, StatCard, Td, Th, THEAD_STYLE, TOTAL_ROW_STYLE, money } from './shared';

const MONTHS_AHEAD = 3;
const qty = (n: number) => (Math.round(n * 100) / 100).toLocaleString('he-IL');

/** Expected expenses of a coming month: open orders + stock + the usual monthly expenses. */
export default function ForecastTab() {
  const ref = useRef<HTMLDivElement>(null);
  const thisMonth = todayJerusalem().slice(0, 7);
  const [month, setMonth] = useState(() => shiftMonth(thisMonth, 1));
  const [data, setData] = useState<ForecastData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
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

  const avg = useMemo(() => averageMonths(data?.past ?? [], chosen), [data, chosen]);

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
  const topUp = withTopUp ? m.topUpCost : 0;
  const materials = round2(m.ordersCost + topUp);
  const total = round2(materials + avg.otherTotal);
  // New orders keep coming in, so a usual month's purchases are shown beside it.
  const usual = round2(Math.max(materials, avg.cogs) + avg.otherTotal);
  const label = monthLabel(data.month);
  const rows = m.rows.filter(r => r.needed > 0 || (withTopUp && r.topUp > 0));

  async function exportExcel() {
    await downloadExcel(`צפי_הוצאות_${month}`, [
      {
        name: 'צפי',
        rows: [
          [`צפי הוצאות — ${label} (לפני מע״מ)`, 'סכום'],
          ['חומרי גלם להזמנות שנרשמו', m.ordersCost],
          ...(withTopUp ? [['השלמת מלאי למינימום', m.topUpCost] as Cell[]] : []),
          ...avg.other.map(o => [o.name, o.amount] as Cell[]),
          ['סה״כ לפי ההזמנות שנרשמו', total],
          ['סה״כ בחודש רגיל', usual],
        ],
      },
      {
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
        <label className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: C.text }}>
          <input type="checkbox" checked={withTopUp} onChange={e => setWithTopUp(e.target.checked)} />
          לכלול השלמת מלאי למינימום
        </label>
      </div>

      <div className="rounded-xl px-4 py-3 text-sm" style={{ backgroundColor: C.amberBg, color: C.text }}>
        {data.orders.target === 0 ? `עוד לא נרשמו הזמנות פתוחות ל${label}.`
          : data.orders.target === 1 ? `ל${label} רשומה כרגע הזמנה פתוחה אחת.`
            : `ל${label} רשומות כרגע ${data.orders.target} הזמנות פתוחות.`}
        {' '}הצפי מתעדכן עם כל הזמנה שנכנסת. עד אז, &quot;חודש רגיל&quot; נותן תמונה קרובה יותר.
      </div>

      <div ref={ref} className="space-y-5 bg-white sm:bg-transparent">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold" style={{ color: C.text }}>צפי הוצאות — {label} <span className="text-xs font-normal" style={{ color: C.sub }}>(לפני מע״מ)</span></h2>
          <ExportButtons onExcel={exportExcel} onImage={() => ref.current ? downloadElementPng(ref.current, `צפי_הוצאות_${month}`) : undefined} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <StatCard label="צפי לפי ההזמנות שנרשמו" value={money(total)} sub="חומרי גלם + הוצאות קבועות" tone="red" icon={TrendingDown} />
          <StatCard label="צפי לחודש רגיל" value={money(usual)} sub={`קניות של ${money(Math.max(materials, avg.cogs))} + הוצאות קבועות`} tone="amber" icon={CalendarClock} />
          <StatCard label="חומרי גלם לקנות" value={money(materials)} sub={withTopUp ? `${money(m.ordersCost)} להזמנות · ${money(m.topUpCost)} השלמת מלאי` : 'להזמנות שנרשמו'} icon={Package} />
          <StatCard label="הוצאות קבועות" value={money(avg.otherTotal)} sub={chosen.size ? `ממוצע של ${chosen.size === 1 ? 'חודש אחד' : `${chosen.size} חודשים`}` : 'לא נבחרו חודשים'} icon={Receipt} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-5 items-start">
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

          <Card className="!p-0 overflow-hidden lg:col-span-2">
            <div className="px-5 py-3 space-y-2" style={{ borderBottom: `1px solid ${C.border}` }}>
              <h3 className="text-sm font-semibold" style={{ color: C.text }}>הוצאות קבועות — ממוצע לחודש</h3>
              <div className="flex flex-wrap gap-1.5">
                {data.past.map(p => {
                  const on = chosen.has(p.key);
                  return (
                    <button key={p.key} type="button" aria-pressed={on} disabled={p.spent <= 0}
                      onClick={() => setChosen(prev => { const n = new Set(prev); if (on) n.delete(p.key); else n.add(p.key); return n; })}
                      className="px-2 py-1 rounded-lg text-xs tabular-nums disabled:opacity-40"
                      style={{ border: `1px solid ${on ? C.gold : C.border}`, backgroundColor: on ? '#FBF0E4' : '#fff', color: on ? C.brand : C.sub }}>
                      {on ? '✓ ' : ''}{monthLabel(p.key)} · {money(p.total)}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs" style={{ color: C.sub }}>
                לחיצה על חודש מוסיפה או מסירה אותו מהממוצע. חודש שנראה חסר (פחות מחצי מחודש רגיל) לא נכלל מראש. בלי קניות חומרי גלם ובלי השקעות לטווח ארוך.
              </p>
            </div>
            {avg.other.length === 0 ? <div className="p-4"><EmptyNote>יש לבחור לפחות חודש אחד.</EmptyNote></div> : (
              <table className="w-full">
                <tbody>
                  {avg.other.map(o => (
                    <tr key={o.name} className={ROW_CLS} style={{ borderTop: `1px solid ${C.border}` }}>
                      <Td className="font-medium">{o.name}</Td><Td className="tabular-nums">{money(o.amount)}</Td>
                    </tr>
                  ))}
                  <tr style={TOTAL_ROW_STYLE}><Td className="font-bold">סה״כ</Td><Td className="font-bold tabular-nums">{money(avg.otherTotal)}</Td></tr>
                </tbody>
              </table>
            )}
          </Card>
        </div>

        {(m.noCost.length > 0 || m.unpriced.length > 0) && (
          <div className="rounded-xl px-4 py-3 text-sm space-y-1" style={{ backgroundColor: C.amberBg, color: C.text }}>
            <p className="font-semibold">לא נכלל בצפי כי חסרים נתונים:</p>
            {m.noCost.length > 0 && <p>מוצרים בלי מתכון או עלות: {m.noCost.map(x => `${x.name} (${qty(x.qty)})`).join(', ')}</p>}
            {m.unpriced.length > 0 && <p>חומרי גלם: {m.unpriced.map(x => `${x.name} — ${x.reason}`).join(', ')}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
