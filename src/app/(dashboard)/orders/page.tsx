'use client';

import { useEffect, useState, useCallback, Suspense, Fragment } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { UrgentBadge } from '@/components/ui/StatusBadge';
import { STATUS_COLORS, PAYMENT_STATUS_COLORS } from '@/constants/theme';
import { PageLoading } from '@/components/ui/LoadingSpinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconSearch, IconExport, IconEye, IconEdit, IconTrash } from '@/components/icons';
import { ActionBtn } from '@/components/ui/RowActions';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { OrderDeleteModal, type DeleteChoice } from '@/components/orders/OrderDeleteModal';
import { paidTotal } from '@/lib/order-balance';
import { BulkActionBar } from '@/components/ui/BulkActionBar';
import { CustomerEditModal } from '@/components/customers/CustomerEditModal';
import toast from 'react-hot-toast';
import { exportToCsv } from '@/lib/exportCsv';
import { formatDate, formatCurrency } from '@/lib/utils';
import type { Order } from '@/types/database';

// Status options for inline pickers — must match the DB enums in
// src/types/database.ts. The full PATCH /api/orders/{id} endpoint is what
// runs side effects (stock deduction on 'בהכנה', invoice/receipt on 'שולם'),
// so the picker just sends the new value and trusts the server.
const ORDER_STATUS_OPTIONS = [
  'חדשה', 'בהכנה', 'מוכנה למשלוח', 'נשלחה', 'הושלמה בהצלחה', 'בוטלה',
] as const;
const PAYMENT_STATUS_OPTIONS = [
  'ממתין', 'שולם', 'חלקי', 'בוטל', 'בארטר',
] as const;

const FALLBACK_COLOR = { bg: '#F5F1EB', text: '#8A7664', border: '#E0D4C2' };

// ── Inline order expansion ────────────────────────────────────────────────────

interface PetitFourSel {
  id: string;
  פטיפור_id: string;
  כמות: number;
  סוגי_פטיפורים: { שם_פטיפור: string } | null;
}

interface OrderLineItem {
  id: string;
  סוג_שורה: string;
  מוצר_id: string | null;
  שם_פריט_מותאם: string | null;
  גודל_מארז: number | null;
  כמות: number;
  הערות_לשורה: string | null;
  מוצרים_למכירה: { שם_מוצר: string } | null;
  בחירת_פטיפורים_בהזמנה: PetitFourSel[];
}

// Full order fetched from /api/orders/[id] — used as the single source of
// truth for the expansion panel so every section always has complete data.
interface FullOrderData {
  id: string;
  מספר_הזמנה: string;
  תאריך_יצירה: string;
  תאריך_אספקה: string | null;
  שעת_אספקה: string | null;
  delivery_time_flexible: boolean;
  סוג_אספקה: string;
  שם_מקבל: string | null;
  טלפון_מקבל: string | null;
  כתובת_מקבל_ההזמנה: string | null;
  עיר: string | null;
  הוראות_משלוח: string | null;
  דמי_משלוח: number | null;
  מקור_ההזמנה: string | null;
  ברכה_טקסט: string | null;
  הערות_להזמנה: string | null;
  אופן_תשלום: string | null;
  סטטוס_הזמנה: string;
  סטטוס_תשלום: string;
  סך_הכל_לתשלום: number | null;
  סכום_הנחה: number | null;
  לקוחות: { שם_פרטי: string; שם_משפחה: string; טלפון: string | null } | null;
  /** People this order ships to, on an order delivered to more than one. */
  נמענים?: { id: string; שם_נמען: string; טלפון_נמען: string | null; כתובת: string | null; עיר: string | null }[];
  מוצרים_בהזמנה: OrderLineItem[];
  תשלומים: { id: string; סכום: number }[];
}

// ── Expansion panel sub-components ───────────────────────────────────────────

function ExpSec({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11.5px] font-bold uppercase tracking-widest mb-1.5 pb-1 border-b"
        style={{ color: '#9B7A5A', borderColor: '#F5ECD8' }}>
        {title}
      </p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function ExpField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-1 leading-4">
      <span className="text-[11px] shrink-0 pt-px" style={{ color: '#9B7A5A', minWidth: '3.5rem' }}>{label}</span>
      <span className={`text-[11px] font-medium break-words ${mono ? 'font-mono' : ''}`} style={{ color: '#2B1A10' }}>{value}</span>
    </div>
  );
}

function ExpBadge({ label, value, colorMap }: {
  label: string;
  value: string;
  colorMap: Record<string, { bg: string; text: string; border: string }>;
}) {
  const c = colorMap[value] ?? FALLBACK_COLOR;
  return (
    <div className="flex items-center gap-1 leading-4">
      <span className="text-[11px] shrink-0" style={{ color: '#9B7A5A', minWidth: '3.5rem' }}>{label}</span>
      <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full border"
        style={{ backgroundColor: c.bg, color: c.text, borderColor: c.border }}>
        {value}
      </span>
    </div>
  );
}

function OrderExpansionPanel({ fo }: { fo: FullOrderData }) {
  const cust      = fo.לקוחות;
  const custName  = cust ? `${cust.שם_פרטי} ${cust.שם_משפחה}`.trim() : null;
  const recName   = fo.שם_מקבל?.trim() || null;
  const recPhone  = fo.טלפון_מקבל?.trim() || null;
  const recDiff   = recName  && recName  !== custName;
  const recPhDiff = recPhone && recPhone !== cust?.טלפון;

  const items      = fo.מוצרים_בהזמנה ?? [];
  // Only rows marked שולם — a ממתין row is a payment link not paid yet.
  const paidAmount = paidTotal(fo.תשלומים);
  const total      = fo.סך_הכל_לתשלום ?? 0;
  const remaining  = Math.max(0, total - paidAmount);
  const addrLine   = [fo.כתובת_מקבל_ההזמנה, fo.עיר].filter(Boolean).join(', ');
  const recipients = fo.נמענים ?? [];

  return (
    <div dir="rtl" className="space-y-2.5">

      {/* ── Top 3-col grid: customer | delivery | order details ── */}
      <div className="grid grid-cols-3 gap-3">

        {/* 1. פרטי לקוח */}
        <ExpSec title="פרטי לקוח">
          <ExpField label="שם"    value={custName || 'לא צוין'} />
          <ExpField label="טלפון" value={cust?.טלפון || 'לא צוין'} />
          {recDiff    && <ExpField label="מקבל"     value={recName!} />}
          {recDiff && recPhDiff && <ExpField label="טל׳ מקבל" value={recPhone!} />}
        </ExpSec>

        {/* 2. אספקה */}
        <ExpSec title="אספקה">
          <ExpField label="סוג"   value={fo.סוג_אספקה} />
          <ExpField label="תאריך" value={fo.תאריך_אספקה ? formatDate(fo.תאריך_אספקה) : 'לא נקבע'} />
          {fo.שעת_אספקה  && <ExpField label="שעה"    value={`${fo.שעת_אספקה}${fo.delivery_time_flexible ? ' (גמיש)' : ''}`} />}
          {recipients.length > 0 ? (
            <ExpField label="נמענים" value={`${recipients.length} כתובות`} />
          ) : (
            addrLine && <ExpField label="כתובת" value={addrLine} />
          )}
          {fo.הוראות_משלוח && <ExpField label="הוראות" value={fo.הוראות_משלוח} />}
        </ExpSec>

        {/* 3. פרטי הזמנה */}
        <ExpSec title="פרטי הזמנה">
          <ExpField label="מס׳"   value={fo.מספר_הזמנה} mono />
          <ExpField label="נוצרה" value={formatDate(fo.תאריך_יצירה)} />
          <ExpBadge label="סטטוס" value={fo.סטטוס_הזמנה} colorMap={STATUS_COLORS} />
          <ExpBadge label="תשלום" value={fo.סטטוס_תשלום} colorMap={PAYMENT_STATUS_COLORS} />
          {fo.אופן_תשלום  && <ExpField label="אמצעי"  value={fo.אופן_תשלום} />}
          {fo.מקור_ההזמנה && <ExpField label="מקור"   value={fo.מקור_ההזמנה} />}
        </ExpSec>
      </div>

      {/* 3b. נמענים — only on orders that ship to several people */}
      {recipients.length > 0 && (
        <ExpSec title={`נמענים (${recipients.length})`}>
          <ul className="space-y-0.5">
            {recipients.map((r, i) => (
              <li key={r.id} className="text-[11px]" style={{ color: '#4A2F1B' }}>
                <span style={{ color: '#9B7A5A' }}>{i + 1}. </span>
                <span className="font-medium">{r.שם_נמען}</span>
                {(r.כתובת || r.עיר) && (
                  <span style={{ color: '#6B4A2D' }}> — {[r.כתובת, r.עיר].filter(Boolean).join(', ')}</span>
                )}
              </li>
            ))}
          </ul>
        </ExpSec>
      )}

      {/* 4. פריטים */}
      <ExpSec title={`פריטים (${items.length})`}>
        {items.length === 0 ? (
          <p className="text-[11px]" style={{ color: '#9B7A5A' }}>אין פריטים</p>
        ) : items.map((item, idx) => {
          const isLast = idx === items.length - 1 && !fo.ברכה_טקסט && !fo.הערות_להזמנה;
          const name =
            item.סוג_שורה === 'מארז'
              ? `מארז ${item.גודל_מארז} פטיפורים`
              : item.מוצרים_למכירה?.שם_מוצר ?? item.שם_פריט_מותאם ?? '—';
          const pfList = item.בחירת_פטיפורים_בהזמנה ?? [];
          return (
            <div key={item.id} className="flex items-start gap-2 py-1"
              style={isLast ? undefined : { borderBottom: '1px solid #F5ECD8' }}>
              <span className="flex-shrink-0 inline-flex items-center justify-center rounded text-[11px] font-bold tabular-nums"
                style={{ minWidth: '1.5rem', height: '1.5rem', backgroundColor: '#F4E8D8', color: '#8B5E34' }}>
                {item.כמות}
              </span>
              <div className="flex-1 min-w-0">
                <span className="text-[11px] font-semibold" style={{ color: '#2B1A10' }}>{name}</span>
                {pfList.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    {pfList.map(pf => (
                      <span key={pf.id} className="text-[11.5px] px-1 py-0.5 rounded"
                        style={{ backgroundColor: '#EFEAF5', color: '#5B21B6' }}>
                        {pf.סוגי_פטיפורים?.שם_פטיפור} × {pf.כמות}
                      </span>
                    ))}
                  </div>
                )}
                {item.הערות_לשורה && (
                  <p className="text-[11px]" style={{ color: '#9B7A5A' }}>{item.הערות_לשורה}</p>
                )}
              </div>
            </div>
          );
        })}
        {fo.ברכה_טקסט && (
          <div className="pt-1.5" style={{ borderTop: '1px solid #F5ECD8' }}>
            <span className="text-[11px]" style={{ color: '#9B7A5A' }}>ברכה: </span>
            <span className="text-[11px] italic" style={{ color: '#4A2F1B' }}>{fo.ברכה_טקסט}</span>
          </div>
        )}
        {fo.הערות_להזמנה && (
          <div className="pt-1.5" style={{ borderTop: '1px solid #F5ECD8' }}>
            <span className="text-[11px]" style={{ color: '#9B7A5A' }}>הערות: </span>
            <span className="text-[11px]" style={{ color: '#4A2F1B' }}>{fo.הערות_להזמנה}</span>
          </div>
        )}
      </ExpSec>

      {/* 5. תשלום */}
      <ExpSec title="תשלום">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <div className="flex items-center gap-1">
            <span className="text-[11px]" style={{ color: '#9B7A5A' }}>סה״כ:</span>
            <span className="text-[12px] font-bold tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(total)}</span>
          </div>
          {paidAmount > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[11px]" style={{ color: '#9B7A5A' }}>שולם:</span>
              <span className="text-[11px] font-semibold tabular-nums" style={{ color: '#2D6648' }}>{formatCurrency(paidAmount)}</span>
            </div>
          )}
          {remaining > 0 && fo.סטטוס_תשלום !== 'שולם' && fo.סטטוס_תשלום !== 'בארטר' && (
            <div className="flex items-center gap-1">
              <span className="text-[11px]" style={{ color: '#9B7A5A' }}>נותר:</span>
              <span className="text-[11px] font-bold tabular-nums" style={{ color: '#9D4B4A' }}>{formatCurrency(remaining)}</span>
            </div>
          )}
          {(fo.דמי_משלוח ?? 0) > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[11px]" style={{ color: '#9B7A5A' }}>משלוח:</span>
              <span className="text-[11px] tabular-nums" style={{ color: '#6B4A2D' }}>{formatCurrency(fo.דמי_משלוח!)}</span>
            </div>
          )}
          {(fo.סכום_הנחה ?? 0) > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-[11px]" style={{ color: '#9B7A5A' }}>הנחה:</span>
              <span className="text-[11px] tabular-nums" style={{ color: '#2D6648' }}>−{formatCurrency(fo.סכום_הנחה!)}</span>
            </div>
          )}
        </div>
      </ExpSec>

    </div>
  );
}

function InlineStatusPicker({
  value,
  options,
  type,
  disabled,
  onChange,
}: {
  value: string;
  options: readonly string[];
  type: 'order' | 'payment';
  disabled?: boolean;
  onChange: (next: string) => void;
}) {
  const colorMap = type === 'order' ? STATUS_COLORS : PAYMENT_STATUS_COLORS;
  const c = colorMap[value] ?? FALLBACK_COLOR;
  return (
    <div className="inline-block relative" onClick={e => e.stopPropagation()}>
      <select
        value={value}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        className="text-xs font-medium rounded-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-100 disabled:cursor-wait whitespace-nowrap"
        style={{
          backgroundColor: c.bg,
          color: c.text,
          border: `1px solid ${c.border}`,
          appearance: 'none',
          WebkitAppearance: 'none',
          MozAppearance: 'none',
          paddingInlineStart: '10px',
          paddingInlineEnd: '20px',
          paddingBlock: '2px',
          opacity: disabled ? 0.6 : 1,
        }}
      >
        {options.map(o => (
          <option key={o} value={o} style={{ backgroundColor: '#fff', color: '#2B1A10' }}>
            {o}
          </option>
        ))}
      </select>
      <span
        aria-hidden
        style={{
          position: 'absolute',
          left: '6px',
          top: '50%',
          transform: 'translateY(-50%)',
          pointerEvents: 'none',
          fontSize: '11.5px',
          color: c.text,
          opacity: 0.7,
        }}
      >
        ▼
      </span>
    </div>
  );
}

const FILTERS = [
  { key: '',            label: 'הכל'             },
  { key: 'drafts',      label: 'טיוטות'          },
  { key: 'today',       label: 'היום'            },
  { key: 'tomorrow',    label: 'מחר'             },
  { key: 'urgent',      label: 'דחופות'          },
  { key: 'unpaid',      label: 'לא שולמו'        },
  { key: 'preparation', label: 'בהכנה'           },
  { key: 'ready',       label: 'מוכנות למשלוח'   },
  { key: 'shipped',     label: 'נשלחו'           },
  { key: 'archive',     label: 'הזמנות בארכיון'  },
];

// ── Production summary bar ────────────────────────────────────────────────
// Fetches aggregated totals for the current week's active orders and shows
// a compact collapsible strip above the orders list.

interface ProdSummaryData {
  orders_count: number;
  products:     { שם_מוצר: string; כמות_כוללת: number }[];
  packages:     { גודל_מארז: number; כמות_כוללת: number; פטיפורים_כוללים: number }[];
  petit_fours:  { פטיפור_id: string; שם_פטיפור: string; כמות_כוללת: number }[];
  custom_items: { שם_פריט_מותאם: string; כמות_כוללת: number }[];
}

function SumStat({ label, value }: { label: string; value: number }) {
  return (
    <span className="text-xs">
      <span className="font-bold" style={{ color: '#2B1A10' }}>{value}</span>
      <span style={{ color: '#8A7664' }}> {label}</span>
    </span>
  );
}
function SumDot() {
  return <span className="text-xs" style={{ color: '#C9B89E' }}>•</span>;
}

function ProductionSummaryBar() {
  const [data, setData] = useState<ProdSummaryData | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const e = new Date(t); e.setDate(e.getDate() + 6);
    const from = t.toISOString().slice(0, 10);
    const to   = e.toISOString().slice(0, 10);
    fetch(`/api/production-summary?date_from=${from}&date_to=${to}`)
      .then(r => r.json())
      .then(json => { if (!json.error) setData(json); })
      .finally(() => setLoading(false));
  }, []);

  const totalProds = data?.products.reduce((s, p) => s + p.כמות_כוללת, 0) ?? 0;
  const totalPkgs  = data?.packages.reduce((s, p) => s + p.כמות_כוללת, 0) ?? 0;
  const totalPF    = data?.petit_fours.reduce((s, p) => s + p.כמות_כוללת, 0) ?? 0;
  const pfTypes    = data?.petit_fours.length ?? 0;
  const totalCust  = (data?.custom_items ?? []).reduce((s, i) => s + i.כמות_כוללת, 0);

  const isEmpty = !loading && data && totalProds === 0 && totalPkgs === 0 && totalPF === 0 && totalCust === 0;

  return (
    <div className="rounded-xl overflow-hidden"
      style={{ border: '1px solid #E8DED2', backgroundColor: '#F8F6F2' }}>

      {/* ── Summary header row ── */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
        <span className="text-xs font-semibold shrink-0" style={{ color: '#8B5E34' }}>
          סיכום ייצור — השבוע
        </span>

        {loading && <span className="text-xs" style={{ color: '#A09080' }}>טוען...</span>}

        {!loading && isEmpty && (
          <span className="text-xs" style={{ color: '#A09080' }}>אין הזמנות פעילות השבוע</span>
        )}

        {!loading && data && !isEmpty && (
          <div className="flex flex-wrap items-center gap-2 flex-1">
            {totalProds > 0 && <SumStat label="מוצרים" value={totalProds} />}
            {totalProds > 0 && totalPkgs > 0 && <SumDot />}
            {totalPkgs > 0  && <SumStat label="מארזים" value={totalPkgs} />}
            {totalPF > 0 && <SumDot />}
            {totalPF > 0    && <SumStat label={`פטיפורים (${pfTypes} סוגים)`} value={totalPF} />}
            {totalCust > 0 && <SumDot />}
            {totalCust > 0  && <SumStat label="ידניים" value={totalCust} />}
            <span className="text-xs" style={{ color: '#B0A090' }}>
              &nbsp;| {data.orders_count} הזמנות
            </span>
          </div>
        )}

        <div className="flex items-center gap-2 ms-auto shrink-0">
          {!loading && data && !isEmpty && (
            <button
              onClick={() => setOpen(o => !o)}
              className="text-xs px-2.5 py-1 rounded-lg transition-colors"
              style={{ color: '#8B5E34', backgroundColor: '#F4E8D8', border: '1px solid #EDD9B4' }}>
              {open ? 'הסתר ▲' : 'הצג פירוט ▼'}
            </button>
          )}
          <Link href="/production-summary"
            className="text-xs transition-colors"
            style={{ color: '#9B7A5A' }}>
            סיכום מלא →
          </Link>
        </div>
      </div>

      {/* ── Expanded breakdown — KPI cards ── */}
      {open && data && !isEmpty && (
        <div className="border-t px-4 py-4" style={{ borderColor: '#E8DED2', backgroundColor: '#FAF7F2' }}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">

            {/* ── Card 1: מוצרים ── */}
            {data.products.length > 0 && (
              <div className="rounded-xl px-4 py-3" style={{ backgroundColor: '#F8F6F2', border: '1px solid #E8DED2' }}>
                {/* KPI header */}
                <div className="flex items-end gap-2 mb-0.5">
                  <span className="text-[28px] font-bold leading-none tabular-nums" style={{ color: '#8B5E34' }}>
                    {totalProds}
                  </span>
                  <span className="text-[11px] font-semibold pb-0.5 leading-4" style={{ color: '#9B7A5A' }}>
                    יחידות
                  </span>
                </div>
                <p className="text-[11px] font-bold mb-2.5" style={{ color: '#2B1A10' }}>מוצרים</p>
                <p className="text-[11px] mb-2" style={{ color: '#B09070' }}>
                  {data.products.length} {data.products.length === 1 ? 'סוג' : 'סוגים'}
                </p>
                {/* Item list */}
                <div className="space-y-1 border-t pt-2" style={{ borderColor: '#E8DED2' }}>
                  {data.products.map((p, i) => (
                    <div key={i} className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] truncate" style={{ color: '#4A2F1B' }}>{p.שם_מוצר}</span>
                      <span className="text-[11px] font-bold tabular-nums shrink-0 px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: '#F4E8D8', color: '#8B5E34' }}>
                        ×{p.כמות_כוללת}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── Card 2: מארזים ── */}
            {data.packages.length > 0 && (
              <div className="rounded-xl px-4 py-3" style={{ backgroundColor: '#F8F6F2', border: '1px solid #E8DED2' }}>
                {/* KPI header */}
                <div className="flex items-end gap-2 mb-0.5">
                  <span className="text-[28px] font-bold leading-none tabular-nums" style={{ color: '#8B5E34' }}>
                    {totalPkgs}
                  </span>
                  <span className="text-[11px] font-semibold pb-0.5 leading-4" style={{ color: '#9B7A5A' }}>
                    יחידות
                  </span>
                </div>
                <p className="text-[11px] font-bold mb-2.5" style={{ color: '#2B1A10' }}>מארזים</p>
                <p className="text-[11px] mb-2" style={{ color: '#B09070' }}>
                  {data.packages.length} {data.packages.length === 1 ? 'גודל' : 'גדלים'}
                  {totalPF > 0 && ` · ${totalPF} פטיפורים`}
                </p>
                {/* Package size rows */}
                <div className="space-y-1 border-t pt-2" style={{ borderColor: '#E8DED2' }}>
                  {data.packages.map(pkg => (
                    <div key={pkg.גודל_מארז} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px]" style={{ color: '#4A2F1B' }}>מארז {pkg.גודל_מארז}</span>
                        <span className="text-[11px] font-bold tabular-nums shrink-0 px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: '#F4E8D8', color: '#8B5E34' }}>
                          ×{pkg.כמות_כוללת}
                        </span>
                      </div>
                      {pkg.פטיפורים_כוללים > 0 && (
                        <p className="text-[11px] pr-1" style={{ color: '#A090A0' }}>
                          {pkg.פטיפורים_כוללים} פטיפורים
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                {/* Petit-four breakdown inside packages card */}
                {data.petit_fours.length > 0 && (
                  <div className="mt-2.5 pt-2 space-y-1 border-t" style={{ borderColor: '#EFEAF5' }}>
                    <p className="text-[11.5px] font-bold uppercase tracking-widest mb-1.5" style={{ color: '#7C5CBF' }}>
                      סוגי פטיפורים
                    </p>
                    {data.petit_fours.map(pf => (
                      <div key={pf.פטיפור_id} className="flex items-center justify-between gap-2">
                        <span className="text-[11px] truncate" style={{ color: '#4A3868' }}>{pf.שם_פטיפור}</span>
                        <span className="text-[11px] font-bold tabular-nums shrink-0 px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: '#EFEAF5', color: '#5B21B6' }}>
                          ×{pf.כמות_כוללת}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Card 3: ידניים / תוספות ── */}
            {data.custom_items.length > 0 && (
              <div className="rounded-xl px-4 py-3" style={{ backgroundColor: '#F8F6F2', border: '1px solid #E8DED2' }}>
                {/* KPI header */}
                <div className="flex items-end gap-2 mb-0.5">
                  <span className="text-[28px] font-bold leading-none tabular-nums" style={{ color: '#8B5E34' }}>
                    {totalCust}
                  </span>
                  <span className="text-[11px] font-semibold pb-0.5 leading-4" style={{ color: '#9B7A5A' }}>
                    יחידות
                  </span>
                </div>
                <p className="text-[11px] font-bold mb-2.5" style={{ color: '#2B1A10' }}>ידניים / תוספות</p>
                <p className="text-[11px] mb-2" style={{ color: '#B09070' }}>
                  {data.custom_items.length} {data.custom_items.length === 1 ? 'פריט' : 'פריטים'}
                </p>
                {/* Item list */}
                <div className="space-y-1 border-t pt-2" style={{ borderColor: '#E8DED2' }}>
                  {data.custom_items.map((item, i) => (
                    <div key={i} className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] truncate" style={{ color: '#4A2F1B' }}>{item.שם_פריט_מותאם}</span>
                      <span className="text-[11px] font-bold tabular-nums shrink-0 px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: '#EEF0F4', color: '#374151' }}>
                        ×{item.כמות_כוללת}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

          </div>
        </div>
      )}
    </div>
  );
}

function OrdersContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentFilter = searchParams.get('filter') || '';

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [count, setCount] = useState(0);
  const [search, setSearch] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Set when the server says an order has an invoice — the delete dialog then
  // asks for "the invoice was cancelled" before it can go ahead.
  const [deleteInvoiceCount, setDeleteInvoiceCount] = useState(0);

  // Bulk selection
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showBulkConfirm, setShowBulkConfirm] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [bulkStatusValue, setBulkStatusValue] = useState('');
  const [bulkPaymentValue, setBulkPaymentValue] = useState('');
  const [bulkUpdating, setBulkUpdating] = useState(false);

  // Bulk tax-invoice issuance — one tax invoice per order, issued in sequence
  // through the same create-document route the order page uses.
  type InvoiceCandidate = { id: string; number: string; customer: string; total: number };
  type InvoiceSkip = { id: string; number: string; customer: string; reason: string };
  const [invoicePlan, setInvoicePlan] = useState<{ eligible: InvoiceCandidate[]; skipped: InvoiceSkip[] } | null>(null);
  const [invoiceChecking, setInvoiceChecking] = useState(false);
  const [invoiceProgress, setInvoiceProgress] = useState<{ done: number; total: number } | null>(null);
  const [invoiceFailures, setInvoiceFailures] = useState<{ number: string; error: string }[]>([]);
  const [invoiceIssued, setInvoiceIssued] = useState(0);
  const [invoiceFinished, setInvoiceFinished] = useState(false);

  // Inline item expansion — fetches the full order from /api/orders/[id] so
  // all 5 sections (customer, delivery, order details, items, payment) always
  // have complete data rather than relying on the partial list-state row.
  const [expandedId, setExpandedId]   = useState<string | null>(null);
  const [loadingItems, setLoadingItems] = useState<string | null>(null);
  const [itemsCache, setItemsCache]   = useState<Map<string, FullOrderData>>(new Map());

  const handleToggleExpand = async (orderId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (expandedId === orderId) { setExpandedId(null); return; }
    if (itemsCache.has(orderId)) { setExpandedId(orderId); return; }
    setLoadingItems(orderId);
    try {
      const res  = await fetch(`/api/orders/${orderId}`);
      const json = await res.json();
      if (json.data) {
        setItemsCache(prev => new Map(prev).set(orderId, json.data));
        setExpandedId(orderId);
      }
    } catch { toast.error('שגיאה בטעינת פריטים'); }
    finally { setLoadingItems(null); }
  };

  // Inline single-row status edits. We optimistically mutate the local row
  // and call PATCH /api/orders/{id} (the same endpoint the order detail page
  // uses), so all server-side side effects fire — stock deduction on the
  // first transition into 'בהכנה', Morning invoice/receipt on the first
  // transition into 'הושלמה בהצלחה' / 'שולם'. Two transitions surface a
  // confirm dialog first; everything else applies directly.
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [pendingChange, setPendingChange] = useState<{
    orderId: string;
    field: 'סטטוס_הזמנה' | 'סטטוס_תשלום';
    oldValue: string;
    newValue: string;
    title: string;
    description: string;
  } | null>(null);

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleSelectAll = () => {
    setSelected(prev => prev.size === orders.length ? new Set() : new Set(orders.map(o => o.id)));
  };
  const clearSelected = () => setSelected(new Set());

  // Clear selection on filter/search change
  useEffect(() => { clearSelected(); }, [currentFilter, search]);

  const deleteQuery = (choice: DeleteChoice) => {
    const qs = new URLSearchParams();
    if (choice.restoreCompleted) qs.set('restoreCompleted', '1');
    if (choice.invoiceCancelled) qs.set('invoiceCancelled', '1');
    return qs.toString();
  };

  const closeDelete = () => { setConfirmId(null); setShowBulkConfirm(false); setDeleteInvoiceCount(0); };

  const handleDelete = async (choice: DeleteChoice) => {
    if (!confirmId) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/orders/${confirmId}?${deleteQuery(choice)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok && json.code === 'has_invoice') { setDeleteInvoiceCount(1); return; }
      if (!res.ok) { toast.error(json.error || 'שגיאה במחיקה'); return; }
      setOrders(prev => prev.filter(o => o.id !== confirmId));
      setCount(prev => prev - 1);
      toast.success('הזמנה נמחקה');
      closeDelete();
    } catch { toast.error('שגיאה במחיקה'); }
    finally { setDeleting(false); }
  };

  const handleBulkDelete = async (choice: DeleteChoice) => {
    setBulkDeleting(true);
    try {
      const res = await fetch('/api/orders/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', ids: Array.from(selected), ...choice }),
      });
      const { succeeded = 0, failed = 0, blockedIds = [] } = await res.json() as { succeeded?: number; failed?: number; blockedIds?: string[] };
      if (succeeded > 0 || failed > 0) fetchOrders();
      if (succeeded > 0) {
        toast.success(`${succeeded} הזמנות נמחקו`);
        setCount(prev => prev - succeeded);
      }
      if (failed > 0) toast.error(`${failed} הזמנות לא נמחקו`);
      if (blockedIds.length > 0) {
        // Keep only the orders that wait for "invoice cancelled" and ask again.
        setSelected(new Set(blockedIds));
        setDeleteInvoiceCount(blockedIds.length);
        return;
      }
      clearSelected();
      closeDelete();
    } catch { toast.error('שגיאה במחיקה'); }
    finally { setBulkDeleting(false); }
  };

  const handleBulkStatus = async () => {
    if (!bulkStatusValue) return;
    setBulkUpdating(true);
    try {
      const res = await fetch('/api/orders/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_status', ids: Array.from(selected), value: bulkStatusValue }),
      });
      const { succeeded, failed } = await res.json();
      if (succeeded > 0) {
        toast.success(`${succeeded} הזמנות עודכנו`);
        setOrders(prev => prev.map(o =>
          selected.has(o.id) ? { ...o, סטטוס_הזמנה: bulkStatusValue as Order['סטטוס_הזמנה'] } : o
        ));
      }
      if (failed > 0) toast.error(`${failed} הזמנות לא עודכנו`);
      clearSelected();
      setShowStatusModal(false);
    } catch { toast.error('שגיאה בעדכון'); }
    finally { setBulkUpdating(false); }
  };

  const handleBulkPayment = async () => {
    if (!bulkPaymentValue) return;
    setBulkUpdating(true);
    try {
      const res = await fetch('/api/orders/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_payment_status', ids: Array.from(selected), value: bulkPaymentValue }),
      });
      const { succeeded, failed } = await res.json();
      if (succeeded > 0) {
        toast.success(`${succeeded} הזמנות עודכנו`);
        setOrders(prev => prev.map(o =>
          selected.has(o.id) ? { ...o, סטטוס_תשלום: bulkPaymentValue as Order['סטטוס_תשלום'] } : o
        ));
      }
      if (failed > 0) toast.error(`${failed} הזמנות לא עודכנו`);
      clearSelected();
      setShowPaymentModal(false);
    } catch { toast.error('שגיאה בעדכון'); }
    finally { setBulkUpdating(false); }
  };

  const openBulkInvoice = async () => {
    setInvoiceChecking(true);
    try {
      const res = await fetch('/api/orders/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'invoice_check', ids: Array.from(selected) }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || 'שגיאה בבדיקת ההזמנות'); return; }
      setInvoiceFailures([]);
      setInvoiceIssued(0);
      setInvoiceFinished(false);
      setInvoiceProgress(null);
      setInvoicePlan({ eligible: json.eligible ?? [], skipped: json.skipped ?? [] });
    } catch { toast.error('שגיאה בבדיקת ההזמנות'); }
    finally { setInvoiceChecking(false); }
  };

  const closeBulkInvoice = () => {
    if (invoiceProgress && !invoiceFinished) return; // don't close mid-run
    if (invoiceFinished && invoiceIssued > 0) clearSelected();
    setInvoicePlan(null);
    setInvoiceProgress(null);
  };

  const runBulkInvoice = async () => {
    if (!invoicePlan || invoicePlan.eligible.length === 0) return;
    const list = invoicePlan.eligible;
    const failures: { number: string; error: string }[] = [];
    let issued = 0;
    setInvoiceProgress({ done: 0, total: list.length });
    // One at a time — Morning numbers documents sequentially and the service
    // can be paused mid-run from the control center; a 503 stops the loop.
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      try {
        const res = await fetch(`/api/orders/${o.id}/create-document`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ documentType: 'tax_invoice' }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok) issued++;
        else {
          failures.push({ number: o.number, error: json.error || `שגיאה (${res.status})` });
          if (res.status === 503) {
            for (const rest of list.slice(i + 1)) failures.push({ number: rest.number, error: 'לא הופקה — השירות כבוי' });
            setInvoiceProgress({ done: list.length, total: list.length });
            break;
          }
        }
      } catch {
        failures.push({ number: o.number, error: 'שגיאת רשת' });
      }
      setInvoiceProgress({ done: i + 1, total: list.length });
    }
    setInvoiceIssued(issued);
    setInvoiceFailures(failures);
    setInvoiceFinished(true);
    if (issued > 0) toast.success(`הופקו ${issued} חשבוניות מס`);
    if (failures.length > 0) toast.error(`${failures.length} חשבוניות לא הופקו`);
  };

  const applyInlineUpdate = async (
    orderId: string,
    field: 'סטטוס_הזמנה' | 'סטטוס_תשלום',
    oldValue: string,
    newValue: string,
  ) => {
    setUpdatingId(orderId);
    setOrders(prev => prev.map(o =>
      o.id === orderId ? { ...o, [field]: newValue } as Order : o,
    ));
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: newValue }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'שגיאה בעדכון');
      toast.success('הסטטוס עודכן');
    } catch (err) {
      // Rollback
      setOrders(prev => prev.map(o =>
        o.id === orderId ? { ...o, [field]: oldValue } as Order : o,
      ));
      toast.error(err instanceof Error ? err.message : 'שגיאה בעדכון');
    } finally {
      setUpdatingId(null);
    }
  };

  // Inline edit of plain order fields (date, time, urgent) straight from the
  // list. Same PATCH as the order page — it also keeps the linked delivery
  // row's date/time in sync.
  const applyFieldPatch = async (order: Order, patch: Partial<Pick<Order, 'תאריך_אספקה' | 'שעת_אספקה' | 'הזמנה_דחופה'>>) => {
    const before = { ...order };
    setUpdatingId(order.id);
    setOrders(prev => prev.map(o => (o.id === order.id ? { ...o, ...patch } as Order : o)));
    try {
      const res = await fetch(`/api/orders/${order.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'שגיאה בעדכון');
      toast.success('ההזמנה עודכנה');
    } catch (err) {
      setOrders(prev => prev.map(o => (o.id === order.id ? before : o)));
      toast.error(err instanceof Error ? err.message : 'שגיאה בעדכון');
    } finally {
      setUpdatingId(null);
    }
  };

  // Customer details edited in place from the list.
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);

  const handleOrderStatusChange = (order: Order, newStatus: string) => {
    if (newStatus === order.סטטוס_הזמנה) return;
    // No confirm for the בהכנה transition — under the current policy
    // (DEDUCT_INVENTORY_ON_ORDER_STATUS = false in src/lib/inventory-deduct.ts)
    // moving to בהכנה does NOT touch inventory. The previous warning was
    // stale and misled the operator about what the click does.
    applyInlineUpdate(order.id, 'סטטוס_הזמנה', order.סטטוס_הזמנה, newStatus);
  };

  const handlePaymentStatusChange = (order: Order, newStatus: string) => {
    if (newStatus === order.סטטוס_תשלום) return;
    if (newStatus === 'שולם' && order.סטטוס_תשלום !== 'שולם') {
      setPendingChange({
        orderId: order.id,
        field: 'סטטוס_תשלום',
        oldValue: order.סטטוס_תשלום,
        newValue: newStatus,
        title: 'שינוי ל"שולם"',
        description: 'לסמן הזמנה זו כשולמה?',
      });
      return;
    }
    applyInlineUpdate(order.id, 'סטטוס_תשלום', order.סטטוס_תשלום, newStatus);
  };

  const confirmPendingChange = () => {
    if (!pendingChange) return;
    const { orderId, field, oldValue, newValue } = pendingChange;
    setPendingChange(null);
    applyInlineUpdate(orderId, field, oldValue, newValue);
  };

  const handleExport = () => {
    exportToCsv('הזמנות.csv',
      ['מספר הזמנה', 'לקוח', 'תאריך אספקה', 'סטטוס', 'סוג אספקה', 'סכום', 'סטטוס תשלום'],
      orders.map(o => [
        o.מספר_הזמנה,
        o.לקוחות ? `${o.לקוחות.שם_פרטי} ${o.לקוחות.שם_משפחה}` : o.שם_מקבל || '',
        o.תאריך_אספקה || '',
        o.סטטוס_הזמנה,
        o.סוג_אספקה,
        o.סך_הכל_לתשלום ?? '',
        o.סטטוס_תשלום,
      ]),
    );
  };

  const fetchOrders = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams({ filter: currentFilter, limit: '100' });
    if (search) params.set('search', search);
    fetch(`/api/orders?${params}`)
      .then(r => r.json())
      .then(({ data, count }) => { setOrders(data || []); setCount(count || 0); })
      .finally(() => setLoading(false));
  }, [currentFilter, search]);

  useEffect(() => {
    const t = setTimeout(fetchOrders, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [fetchOrders]);

  const allSelected = orders.length > 0 && selected.size === orders.length;
  const someSelected = selected.size > 0 && selected.size < orders.length;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 max-w-xs">
          <div className="absolute inset-y-0 flex items-center pointer-events-none" style={{ right: '10px' }}>
            <IconSearch className="w-4 h-4 text-[#9B7A5A]" />
          </div>
          <input
            type="text"
            placeholder="חיפוש לפי מספר, לקוח, טלפון..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pr-9 pl-3 py-2 text-sm rounded-lg border bg-white focus:outline-none focus:ring-2 focus:ring-amber-100 focus:border-amber-400"
            style={{ borderColor: '#DDD0BC', color: '#2B1A10' }}
          />
        </div>

        <div className="flex flex-wrap gap-1.5 flex-1">
          {FILTERS.map(f => {
            const isArchive = f.key === 'archive';
            const isActive  = currentFilter === f.key;
            return (
              <button
                key={f.key}
                onClick={() => router.push(f.key ? `/orders?filter=${f.key}` : '/orders')}
                className="px-3 py-1.5 rounded-lg text-xs font-medium transition-all border"
                style={
                  isActive && isArchive
                    ? { backgroundColor: '#2D6648', color: '#fff',     borderColor: '#2D6648' }
                    : isArchive
                    ? { backgroundColor: '#E4EEE8', color: '#2D6648',  borderColor: '#BBF7D0' }
                    : isActive
                    ? { backgroundColor: '#8B5E34', color: '#FFFFFF',  borderColor: '#8B5E34' }
                    : { backgroundColor: '#FFFFFF',  color: '#6B4A2D', borderColor: '#DDD0BC' }
                }
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <Link href="/orders/new" className="flex-shrink-0">
          <Button size="sm">+ הזמנה חדשה</Button>
        </Link>
        <button
          onClick={handleExport}
          className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border bg-white hover:bg-[#FAF7F2] transition-all duration-200"
          style={{ borderColor: '#D8CCBA', color: '#8B5E34' }}
        >
          <IconExport className="w-3.5 h-3.5" />
          ייצוא לאקסל
        </button>
      </div>

      {/* ── Production summary ── */}
      <ProductionSummaryBar />

      <p className="text-xs" style={{ color: '#9B7A5A' }}>
        {count} הזמנות
      </p>

      {loading ? (
        <PageLoading />
      ) : orders.length === 0 ? (
        <EmptyState
          title="אין הזמנות"
          description="לא נמצאו הזמנות התואמות לסינון"
          action={<Link href="/orders/new"><Button>+ הזמנה חדשה</Button></Link>}
        />
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ backgroundColor: '#FAF7F0', borderBottom: '1px solid #E8DED2' }}>
                  <th className="px-4 py-3" style={{ width: '40px', minWidth: '40px' }}>
                    <input
                      type="checkbox"
                      className="w-3.5 h-3.5 cursor-pointer"
                      style={{ accentColor: '#8B5E34' }}
                      checked={allSelected}
                      ref={el => { if (el) el.indeterminate = someSelected; }}
                      onChange={toggleSelectAll}
                    />
                  </th>
                  {['מספר הזמנה', 'לקוח', 'תאריך אספקה', 'שעה', 'סטטוס', 'תשלום', 'אספקה', 'סכום', ''].map(h => (
                    <th
                      key={h}
                      className="px-4 py-3 text-right text-xs font-semibold"
                      style={{ color: '#6B4A2D' }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {orders.map(order => {
                  const isSelected  = selected.has(order.id);
                  const isExpanded  = expandedId === order.id;
                  const isItemsLoading = loadingItems === order.id;
                  const customer = (order as Order & { לקוחות?: { שם_פרטי: string; שם_משפחה: string } }).לקוחות;
                  return (
                    <Fragment key={order.id}>
                      <tr
                        className="group hover:bg-amber-50 transition-colors cursor-pointer border-b"
                        style={{
                          borderColor: '#F5ECD8',
                          backgroundColor: isExpanded ? '#FEF9EF' : isSelected ? '#FEF9EF' : undefined,
                        }}
                        onClick={() => router.push(`/orders/${order.id}`)}
                      >
                        <td className="px-4 py-3" style={{ width: '40px', minWidth: '40px' }} onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="w-3.5 h-3.5 cursor-pointer"
                            style={{ accentColor: '#8B5E34' }}
                            checked={isSelected}
                            onChange={() => toggleSelect(order.id)}
                            onClick={e => e.stopPropagation()}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold" style={{ color: '#8B5E34' }}>
                              {order.מספר_הזמנה}
                            </span>
                            {order.הזמנה_דחופה && <UrgentBadge />}
                            <button
                              type="button"
                              onClick={e => { e.stopPropagation(); applyFieldPatch(order, { הזמנה_דחופה: !order.הזמנה_דחופה }); }}
                              disabled={updatingId === order.id}
                              title={order.הזמנה_דחופה ? 'בטלי סימון דחופה' : 'סמני כדחופה'}
                              className="text-[11px] px-1.5 py-0.5 rounded-full border transition-opacity opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-amber-50 disabled:opacity-50"
                              style={{ borderColor: '#E8DED2', color: '#9B7A5A' }}
                            >
                              {order.הזמנה_דחופה ? 'לא דחוף' : 'דחוף?'}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-medium text-xs" style={{ color: '#2B1A10' }}>
                          <span className="inline-flex items-center gap-1">
                            {customer ? `${customer.שם_פרטי} ${customer.שם_משפחה}` : '-'}
                            {order.לקוח_id && (
                              <button
                                type="button"
                                onClick={e => { e.stopPropagation(); setEditCustomerId(order.לקוח_id); }}
                                title="עריכת פרטי הלקוח"
                                aria-label="עריכת פרטי הלקוח"
                                className="p-0.5 rounded transition-colors hover:bg-amber-100"
                                style={{ color: '#B0A090' }}
                              >
                                <IconEdit className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-xs" onClick={e => e.stopPropagation()}>
                          <input
                            type="date"
                            value={order.תאריך_אספקה ? order.תאריך_אספקה.slice(0, 10) : ''}
                            disabled={updatingId === order.id}
                            onChange={e => { if (e.target.value) applyFieldPatch(order, { תאריך_אספקה: e.target.value }); }}
                            title="שינוי תאריך אספקה"
                            className="px-1.5 py-1 rounded-lg border bg-transparent hover:bg-white focus:bg-white focus:outline-none disabled:opacity-50"
                            style={{ borderColor: 'transparent', color: '#6B4A2D' }}
                            onFocus={e => (e.currentTarget.style.borderColor = '#DDD0BC')}
                            onBlur={e => (e.currentTarget.style.borderColor = 'transparent')}
                          />
                        </td>
                        <td className="px-2 py-2 text-xs" onClick={e => e.stopPropagation()}>
                          <input
                            type="time"
                            defaultValue={order.שעת_אספקה ? order.שעת_אספקה.slice(0, 5) : ''}
                            key={`${order.id}:${order.שעת_אספקה ?? ''}`}
                            disabled={updatingId === order.id}
                            onBlur={e => {
                              e.currentTarget.style.borderColor = 'transparent';
                              const v = e.target.value || null;
                              if ((v ?? '') !== (order.שעת_אספקה ?? '').slice(0, 5)) applyFieldPatch(order, { שעת_אספקה: v });
                            }}
                            onFocus={e => (e.currentTarget.style.borderColor = '#DDD0BC')}
                            title="שינוי שעת אספקה"
                            className="px-1.5 py-1 rounded-lg border bg-transparent hover:bg-white focus:bg-white focus:outline-none disabled:opacity-50"
                            style={{ borderColor: 'transparent', color: '#6B4A2D' }}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <InlineStatusPicker
                            value={order.סטטוס_הזמנה}
                            options={ORDER_STATUS_OPTIONS}
                            type="order"
                            disabled={updatingId === order.id}
                            onChange={next => handleOrderStatusChange(order, next)}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <InlineStatusPicker
                            value={order.סטטוס_תשלום}
                            options={PAYMENT_STATUS_OPTIONS}
                            type="payment"
                            disabled={updatingId === order.id}
                            onChange={next => handlePaymentStatusChange(order, next)}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className="text-xs px-2 py-0.5 rounded-full border"
                            style={
                              order.סוג_אספקה === 'משלוח'
                                ? { backgroundColor: '#EAF0F5', color: '#1D4ED8', borderColor: '#BFDBFE' }
                                : { backgroundColor: '#FFFFFF', color: '#6B7280', borderColor: '#EEF0F4' }
                            }
                          >
                            {order.סוג_אספקה}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-semibold text-xs" style={{ color: '#2B1A10' }}>
                          {formatCurrency(order.סך_הכל_לתשלום)}
                        </td>
                        <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center gap-0.5">
                            {/* Expand/collapse chevron */}
                            <button
                              type="button"
                              onClick={e => handleToggleExpand(order.id, e)}
                              className="flex items-center justify-center rounded-lg border transition-all"
                              style={{
                                width: '1.625rem', height: '1.625rem',
                                backgroundColor: isExpanded ? '#F4E8D8' : '#FFFFFF',
                                borderColor: '#DDD0BC',
                                color: '#8B5E34',
                              }}
                              title="הצג פריטי הזמנה"
                            >
                              {isItemsLoading ? (
                                <span className="text-[11.5px]">…</span>
                              ) : (
                                <svg viewBox="0 0 16 16" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                                  <path d={isExpanded ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} />
                                </svg>
                              )}
                            </button>
                            <ActionBtn title="צפייה" href={`/orders/${order.id}`} icon={<IconEye className="w-4 h-4" />} />
                            <ActionBtn title="עריכה" href={`/orders/${order.id}`} icon={<IconEdit className="w-4 h-4" />} />
                            <ActionBtn title="מחיקה" variant="danger" onClick={() => setConfirmId(order.id)} icon={<IconTrash className="w-4 h-4" />} />
                          </div>
                        </td>
                      </tr>
                      {/* ── Inline full-order expansion ── */}
                      {isExpanded && (
                        <tr style={{ backgroundColor: '#FAF7F2' }}>
                          <td colSpan={10} className="px-4 pt-0 pb-3">
                            <div
                              className="rounded-xl border px-4 py-3"
                              style={{ backgroundColor: '#F8F6F2', borderColor: '#E8DED2' }}
                            >
                              {isItemsLoading ? (
                                <p className="text-xs py-1" style={{ color: '#9B7A5A' }}>טוען...</p>
                              ) : itemsCache.has(order.id) ? (
                                <OrderExpansionPanel fo={itemsCache.get(order.id)!} />
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <CustomerEditModal
        customerId={editCustomerId}
        onClose={() => setEditCustomerId(null)}
        onSaved={row => setOrders(prev => prev.map(o => (o.לקוח_id === row.id
          ? { ...o, לקוחות: { ...((o as Order & { לקוחות?: object }).לקוחות ?? {}), שם_פרטי: row.שם_פרטי, שם_משפחה: row.שם_משפחה, טלפון: row.טלפון } } as Order
          : o)))}
      />

      {/* Single delete */}
      <OrderDeleteModal
        open={!!confirmId}
        subject={`ההזמנה ${orders.find(o => o.id === confirmId)?.מספר_הזמנה ?? ''}`.trim()}
        completedCount={orders.find(o => o.id === confirmId)?.סטטוס_הזמנה === 'הושלמה בהצלחה' ? 1 : 0}
        invoiceCount={deleteInvoiceCount}
        onClose={closeDelete}
        onConfirm={handleDelete}
        loading={deleting}
      />

      {/* Inline status change confirm — only fires for the two side-effect
          transitions ('בהכנה' deducts stock; 'שולם' triggers Morning). */}
      <ConfirmModal
        open={!!pendingChange}
        title={pendingChange?.title || 'אישור עדכון'}
        description={pendingChange?.description || ''}
        confirmLabel="המשך"
        onClose={() => setPendingChange(null)}
        onConfirm={confirmPendingChange}
      />

      {/* Bulk delete confirm */}
      <OrderDeleteModal
        open={showBulkConfirm}
        subject={`${selected.size} הזמנות`}
        completedCount={orders.filter(o => selected.has(o.id) && o.סטטוס_הזמנה === 'הושלמה בהצלחה').length}
        invoiceCount={deleteInvoiceCount}
        onClose={closeDelete}
        onConfirm={handleBulkDelete}
        loading={bulkDeleting}
      />

      {/* Bulk action bar */}
      <BulkActionBar
        count={selected.size}
        onClear={clearSelected}
        actions={[
          {
            label: 'שינוי סטטוס',
            onClick: () => { setBulkStatusValue(''); setShowStatusModal(true); },
          },
          {
            label: 'סטטוס תשלום',
            onClick: () => { setBulkPaymentValue(''); setShowPaymentModal(true); },
          },
          {
            label: invoiceChecking ? 'בודקת...' : 'הפקת חשבוניות מס',
            onClick: () => { if (!invoiceChecking) void openBulkInvoice(); },
          },
          {
            label: 'מחיקה',
            variant: 'danger',
            icon: <IconTrash className="w-3.5 h-3.5" />,
            onClick: () => setShowBulkConfirm(true),
          },
        ]}
      />

      {/* Bulk status modal */}
      {showStatusModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(20,12,4,0.22)', backdropFilter: 'blur(2px)' }}
          onClick={() => setShowStatusModal(false)}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-xs p-6"
            style={{ border: '1px solid #E8DED2', boxShadow: '0 8px 32px rgba(58,42,26,0.10)' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 className="text-sm font-semibold mb-4" style={{ color: '#3A2A1A' }}>
              שינוי סטטוס — {selected.size} הזמנות
            </h2>
            <select
              value={bulkStatusValue}
              onChange={e => setBulkStatusValue(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border mb-5 focus:outline-none focus:ring-2 focus:ring-amber-100"
              style={{ borderColor: '#DDD0BC', color: '#2B1A10' }}
            >
              <option value="">בחר סטטוס...</option>
              {['חדשה', 'בהכנה', 'מוכנה לאיסוף', 'נשלחה', 'הושלמה בהצלחה', 'בוטלה'].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowStatusModal(false)}
                className="px-4 py-2 text-sm rounded-xl border"
                style={{ borderColor: '#D8CCBA', color: '#6B4A2D' }}
              >
                ביטול
              </button>
              <button
                onClick={handleBulkStatus}
                disabled={!bulkStatusValue || bulkUpdating}
                className="px-4 py-2 text-sm rounded-xl text-white disabled:opacity-40"
                style={{ backgroundColor: '#8B5E34' }}
              >
                {bulkUpdating ? '...' : 'עדכן'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk tax-invoice modal */}
      {invoicePlan && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(20,12,4,0.22)', backdropFilter: 'blur(2px)' }}
          onClick={closeBulkInvoice}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-md p-6 max-h-[85vh] flex flex-col"
            style={{ border: '1px solid #E8DED2', boxShadow: '0 8px 32px rgba(58,42,26,0.10)' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 className="text-sm font-semibold mb-1" style={{ color: '#3A2A1A' }}>
              הפקת חשבוניות מס במרוכז
            </h2>
            <p className="text-xs mb-4" style={{ color: '#8A7664' }}>
              לכל הזמנה תופק חשבונית מס נפרדת ב-Morning, על שם הלקוח ולפי הסכום שבהזמנה.
            </p>

            <div className="overflow-y-auto flex-1 space-y-4 text-sm">
              {invoicePlan.eligible.length > 0 && (
                <div>
                  <div className="text-xs font-semibold mb-1.5" style={{ color: '#3A2A1A' }}>
                    יופקו {invoicePlan.eligible.length} חשבוניות מס
                  </div>
                  <ul className="space-y-1">
                    {invoicePlan.eligible.map(o => (
                      <li key={o.id} className="text-xs" style={{ color: '#2B1A10' }}>
                        {o.number || '—'} · {o.customer || 'ללא שם'}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {invoicePlan.skipped.length > 0 && (
                <div>
                  <div className="text-xs font-semibold mb-1.5" style={{ color: '#8A7664' }}>
                    ידולגו {invoicePlan.skipped.length} הזמנות
                  </div>
                  <ul className="space-y-1">
                    {invoicePlan.skipped.map(o => (
                      <li key={o.id} className="flex justify-between gap-3 text-xs" style={{ color: '#8A7664' }}>
                        <span>{o.number || '—'} · {o.customer || 'ללא שם'}</span>
                        <span>{o.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {invoicePlan.eligible.length === 0 && (
                <p className="text-xs" style={{ color: '#8A7664' }}>אין בבחירה הזמנות שאפשר להפיק להן חשבונית מס.</p>
              )}
              {invoiceFinished && invoiceFailures.length > 0 && (
                <div className="rounded-xl p-3" style={{ backgroundColor: '#FDF0EE', color: '#9B2C2C' }}>
                  <div className="text-xs font-semibold mb-1">לא הופקו:</div>
                  <ul className="space-y-0.5">
                    {invoiceFailures.map((f, i) => (
                      <li key={i} className="text-xs">{f.number || '—'} — {f.error}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {invoiceProgress && !invoiceFinished && (
              <p className="text-xs mt-4" style={{ color: '#6B4A2D' }}>
                מפיקה {invoiceProgress.done} מתוך {invoiceProgress.total}...
              </p>
            )}
            {invoiceFinished && (
              <p className="text-xs mt-4 font-semibold" style={{ color: '#3A2A1A' }}>
                הופקו {invoiceIssued} מתוך {invoicePlan.eligible.length} חשבוניות מס.
              </p>
            )}

            <div className="flex gap-3 justify-end mt-5">
              {!invoiceFinished ? (
                <>
                  <button
                    onClick={closeBulkInvoice}
                    disabled={!!invoiceProgress}
                    className="px-4 py-2 text-sm rounded-xl border disabled:opacity-40"
                    style={{ borderColor: '#D8CCBA', color: '#6B4A2D' }}
                  >
                    ביטול
                  </button>
                  <button
                    onClick={runBulkInvoice}
                    disabled={invoicePlan.eligible.length === 0 || !!invoiceProgress}
                    className="px-4 py-2 text-sm rounded-xl text-white disabled:opacity-40"
                    style={{ backgroundColor: '#8B5E34' }}
                  >
                    {invoiceProgress ? 'מפיקה...' : `הפק ${invoicePlan.eligible.length} חשבוניות`}
                  </button>
                </>
              ) : (
                <button
                  onClick={closeBulkInvoice}
                  className="px-4 py-2 text-sm rounded-xl text-white"
                  style={{ backgroundColor: '#8B5E34' }}
                >
                  סגירה
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk payment modal */}
      {showPaymentModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(20,12,4,0.22)', backdropFilter: 'blur(2px)' }}
          onClick={() => setShowPaymentModal(false)}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-xs p-6"
            style={{ border: '1px solid #E8DED2', boxShadow: '0 8px 32px rgba(58,42,26,0.10)' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 className="text-sm font-semibold mb-4" style={{ color: '#3A2A1A' }}>
              שינוי סטטוס תשלום — {selected.size} הזמנות
            </h2>
            <select
              value={bulkPaymentValue}
              onChange={e => setBulkPaymentValue(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border mb-5 focus:outline-none focus:ring-2 focus:ring-amber-100"
              style={{ borderColor: '#DDD0BC', color: '#2B1A10' }}
            >
              <option value="">בחר סטטוס...</option>
              {['שולם', 'ממתין', 'בוטל'].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowPaymentModal(false)}
                className="px-4 py-2 text-sm rounded-xl border"
                style={{ borderColor: '#D8CCBA', color: '#6B4A2D' }}
              >
                ביטול
              </button>
              <button
                onClick={handleBulkPayment}
                disabled={!bulkPaymentValue || bulkUpdating}
                className="px-4 py-2 text-sm rounded-xl text-white disabled:opacity-40"
                style={{ backgroundColor: '#8B5E34' }}
              >
                {bulkUpdating ? '...' : 'עדכן'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function OrdersPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <OrdersContent />
    </Suspense>
  );
}
