'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Tabs } from '@/components/ui/Tabs';
import { PageLoading } from '@/components/ui/LoadingSpinner';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { IconWhatsApp, IconEdit, IconChevronLeft, IconPlus } from '@/components/icons';
import { CustomerOrdersModal } from '@/components/customers/CustomerOrdersModal';
import { BulkOrdersEditModal } from '@/components/orders/BulkOrdersEditModal';
import { isTaxDocument } from '@/lib/combined-invoice';
import { CustomerCommunication } from '@/components/CustomerCommunication';
import { formatDate, formatCurrency } from '@/lib/utils';
import { balanceShown, vatAddedOnTop, type PaymentLike } from '@/lib/order-balance';
import toast from 'react-hot-toast';
import type { Customer, Order, Invoice, CommunicationLog, CustomerCredit } from '@/types/database';
import { useConfirm } from '@/components/ui/ConfirmProvider';

const ORDER_STATUSES: string[] = ['חדשה', 'בהכנה', 'מוכנה למשלוח', 'נשלחה', 'הושלמה בהצלחה', 'בוטלה'];

/* ─── types ──────────────────────────────────────────────────────────────── */
type FullCustomer = Customer & {
  הזמנות: Order[];
  חשבוניות: Invoice[];
  קבצים: { id: string; file_name: string; file_url: string; uploaded_at: string }[];
  תיעוד_תקשורת: CommunicationLog[];
};

type SideTab = 'invoices' | 'files' | 'notes' | 'credit';

type InvoiceOrderItem = {
  id: string;
  סוג_שורה: string;
  גודל_מארז: number | null;
  כמות: number;
  מחיר_ליחידה: number;
  סהכ: number;
  הערות_לשורה: string | null;
  מוצרים_למכירה: { שם_מוצר: string } | null;
  בחירת_פטיפורים_בהזמנה: Array<{ כמות: number; סוגי_פטיפורים: { שם_פטיפור: string } }>;
};
type InvoiceOrderData = {
  מספר_הזמנה: string;
  סכום_לפני_הנחה: number | null;
  סכום_הנחה: number | null;
  סך_הכל_לתשלום: number | null;
  דמי_משלוח: number | null;
  סוג_הנחה: string | null;
  ערך_הנחה: number | null;
  אופן_תשלום: string | null;
  מוצרים_בהזמנה: InvoiceOrderItem[];
};

function getMorningViewUrl(stored: string | null): string | null {
  if (!stored) return null;
  const t = stored.trim();
  if (t.startsWith('{')) {
    try { const p = JSON.parse(t); return p.he ?? p.origin ?? null; } catch { return null; }
  }
  return t;
}

function buildItemDesc(item: InvoiceOrderItem): string {
  let desc = '';
  if (item.סוג_שורה === 'מארז' && item.גודל_מארז) {
    desc = `מארז פטיפורים ${item.גודל_מארז} יחידות`;
    const sel = item.בחירת_פטיפורים_בהזמנה ?? [];
    if (sel.length > 0) desc += ` (${sel.map(s => `${s.סוגי_פטיפורים?.שם_פטיפור} ×${s.כמות}`).join(', ')})`;
  } else {
    desc = item.מוצרים_למכירה?.שם_מוצר ?? 'פריט';
  }
  if (item.הערות_לשורה) desc += ` — ${item.הערות_לשורה}`;
  return desc;
}

/* ─── inline icon helpers ────────────────────────────────────────────────── */
function IUser() {
  return (
    <svg className="h-9 w-9" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.3} style={{ color: '#8B5E34' }}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
    </svg>
  );
}
function ICart({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z" />
    </svg>
  );
}
function ITrend({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.28m5.94 2.28l-2.28 5.941" />
    </svg>
  );
}
function IFile({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
    </svg>
  );
}
function ICard({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
    </svg>
  );
}
function ITag({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
    </svg>
  );
}
function IEye({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}
function IPhone({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z" />
    </svg>
  );
}
function IMail({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
    </svg>
  );
}
function IMap({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
    </svg>
  );
}
function ICalendar({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
    </svg>
  );
}
function IWallet({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a2.25 2.25 0 00-2.25-2.25H15a3 3 0 11-6 0H5.25A2.25 2.25 0 003 12m18 0v6a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 18v-6m18 0V9M3 12V9m18-3a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 9m18 0V6a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 6v3" />
    </svg>
  );
}

/* ─── helper components ──────────────────────────────────────────────────── */
function SectionHeader({ icon, title, subtitle, action }: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between mb-4">
      <div className="flex items-center gap-2">
        <span style={{ color: '#C6A77D' }}>{icon}</span>
        <div>
          <h3 className="font-semibold text-sm" style={{ color: '#3A2A1A' }}>{title}</h3>
          {subtitle && <p className="text-xs" style={{ color: '#8A7664' }}>{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

function StatCard({ icon, label, value, hint, tone }: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  hint?: string;
  tone: 'primary' | 'success' | 'info' | 'warning';
}) {
  void tone;
  return (
    <div
      className="rounded-2xl p-5 bg-white"
      style={{ border: '1px solid #E8DED2', boxShadow: '0 2px 8px rgba(58,42,26,0.04)' }}
    >
      <div className="mb-3" style={{ color: '#C6A77D' }}>{icon}</div>
      <div
        className="text-[1.75rem] font-bold tabular-nums leading-none mb-1.5"
        style={{ color: '#3A2A1A', letterSpacing: '-0.03em' }}
      >
        {value}
      </div>
      <div className="text-xs font-medium" style={{ color: '#8A7664' }}>{label}</div>
      {hint && <div className="text-xs mt-0.5" style={{ color: '#B0A090' }}>{hint}</div>}
    </div>
  );
}

function EmptyState({ icon, title, text, action }: {
  icon: React.ReactNode;
  title: string;
  text?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="py-10 text-center">
      <div className="h-12 w-12 rounded-xl mx-auto mb-3 flex items-center justify-center" style={{ backgroundColor: '#F5EFE8', color: '#C6A77D' }}>
        {icon}
      </div>
      <p className="font-medium text-sm mb-1" style={{ color: '#3A2A1A' }}>{title}</p>
      {text && <p className="text-xs mb-4" style={{ color: '#8A7664' }}>{text}</p>}
      {action}
    </div>
  );
}

function StatusPill({ label, color }: { label: string; color: string }) {
  const map: Record<string, { bg: string; text: string; border: string }> = {
    פעיל:  { bg: '#E4EEE8', text: '#2D6648', border: '#BDD5C0' },
    חוזר:  { bg: '#EAF0F5', text: '#2A4C6A', border: '#B6CCDD' },
    פרטי:          { bg: '#F5F1EB', text: '#6B4B32', border: '#E0D4C2' },
    עסקי:          { bg: '#EEEAF4', text: '#4A3868', border: '#CCC4D8' },
    'עסקי - קבוע': { bg: '#EEEAF4', text: '#4A3868', border: '#CCC4D8' },
    'עסקי - כמות': { bg: '#EAF0F5', text: '#2A4C6A', border: '#B6CCDD' },
  };
  const s = map[color] || { bg: '#F5F1EB', text: '#6B4B32', border: '#E0D4C2' };
  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border"
      style={{ backgroundColor: s.bg, color: s.text, borderColor: s.border }}
    >
      {label}
    </span>
  );
}

/* ─── page ───────────────────────────────────────────────────────────────── */
export default function CustomerDetailPage() {
  const confirm = useConfirm();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const [customer, setCustomer] = useState<FullCustomer | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<string | null>(null);

  // Order status changed right from the customer's history — same PATCH as
  // the orders list, so all server-side side effects still fire.
  const changeOrderStatus = async (orderId: string, next: string) => {
    const prev = customer?.הזמנות.find(o => o.id === orderId)?.סטטוס_הזמנה;
    if (!prev || prev === next) return;
    setStatusSavingId(orderId);
    setCustomer(c => c ? { ...c, הזמנות: c.הזמנות.map(o => o.id === orderId ? { ...o, סטטוס_הזמנה: next as Order['סטטוס_הזמנה'] } : o) } : c);
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ סטטוס_הזמנה: next }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'שגיאה בעדכון');
      toast.success('הסטטוס עודכן');
    } catch (err) {
      setCustomer(c => c ? { ...c, הזמנות: c.הזמנות.map(o => o.id === orderId ? { ...o, סטטוס_הזמנה: prev } : o) } : c);
      toast.error(err instanceof Error ? err.message : 'שגיאה בעדכון');
    } finally { setStatusSavingId(null); }
  };
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editForm, setEditForm] = useState<Partial<Customer>>({});
  const [sideTab, setSideTab] = useState<SideTab>('invoices');
  const [businessLogoUrl, setBusinessLogoUrl] = useState<string | null>(null);
  const [invoiceView, setInvoiceView] = useState<Invoice | null>(null);
  const [invoiceOrder, setInvoiceOrder] = useState<InvoiceOrderData | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [ordersModalOpen, setOrdersModalOpen] = useState(false);
  const [selectedOrders, setSelectedOrders] = useState<Set<string>>(new Set());
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const toggleOrder = (orderId: string) => setSelectedOrders(prev => {
    const next = new Set(prev);
    if (next.has(orderId)) next.delete(orderId); else next.add(orderId);
    return next;
  });
  const [creditBalance, setCreditBalance] = useState(0);
  const [creditTransactions, setCreditTransactions] = useState<CustomerCredit[]>([]);
  const [creditLoading, setCreditLoading] = useState(true);
  const [showAddCreditModal, setShowAddCreditModal] = useState(false);
  const [addCreditAmount, setAddCreditAmount] = useState('');
  const [addCreditReason, setAddCreditReason] = useState('');
  const [addCreditType, setAddCreditType] = useState<'credit_added' | 'credit_adjustment'>('credit_added');
  const [addCreditSaving, setAddCreditSaving] = useState(false);

  useEffect(() => {
    fetch(`/api/customers/${id}`)
      .then(r => r.json())
      .then(({ data }) => { setCustomer(data); setEditForm(data); })
      .finally(() => setLoading(false));
    fetch(`/api/customers/${id}/credit`)
      .then(r => r.json())
      .then(({ balance, transactions }) => {
        setCreditBalance(balance ?? 0);
        setCreditTransactions(transactions ?? []);
      })
      .finally(() => setCreditLoading(false));
  }, [id]);

  useEffect(() => {
    fetch('/api/settings')
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (j?.data?.logo_url) setBusinessLogoUrl(j.data.logo_url); })
      .catch(() => {});
  }, []);

  const reloadCustomer = async () => {
    const res = await fetch(`/api/customers/${id}`);
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data) setCustomer(json.data);
    else toast.error('הנתונים לא התרעננו — יש לרענן את הדף');
  };

  const openInvoiceView = async (inv: Invoice) => {
    setInvoiceView(inv);
    setInvoiceOrder(null);
    setInvoiceLoading(true);
    try {
      const res = await fetch(`/api/orders/${inv.הזמנה_id}`);
      const { data } = await res.json();
      setInvoiceOrder(data as InvoiceOrderData);
    } finally {
      setInvoiceLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!(await confirm('האם למחוק את הלקוח לצמיתות?'))) return;
    try {
      const res = await fetch(`/api/customers/${id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      toast.success('הלקוח נמחק');
      router.push('/customers');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה במחיקה');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: Partial<Customer> = {
        שם_פרטי:     editForm.שם_פרטי,
        שם_משפחה:    editForm.שם_משפחה,
        טלפון:       editForm.טלפון,
        אימייל:      editForm.אימייל,
        מספר_זהות:   editForm.מספר_זהות?.trim() || null,
        פטור_ממעמ:   editForm.פטור_ממעמ === true,
        סוג_לקוח:    editForm.סוג_לקוח,
        סטטוס_לקוח:  editForm.סטטוס_לקוח,
        מקור_הגעה:   editForm.מקור_הגעה,
        אחוז_הנחה:   editForm.אחוז_הנחה,
        הערות:       editForm.הערות,
        // Saved address (migration 022). Empty strings normalize to null so
        // an emptied field clears the saved address rather than storing "".
        כתובת:       editForm.כתובת?.trim()       || null,
        עיר:         editForm.עיר?.trim()         || null,
        הערות_כתובת: editForm.הערות_כתובת?.trim() || null,
      };
      const res = await fetch(`/api/customers/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setCustomer(prev => prev ? { ...prev, ...json.data } : prev);
      setEditing(false);
      toast.success('לקוח עודכן');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשמירה');
    } finally { setSaving(false); }
  };

  const creditTypeLabel = (type: string) => {
    if (type === 'credit_added') return 'זיכוי שנוסף';
    if (type === 'credit_used') return 'זיכוי שנוצל';
    if (type === 'credit_adjustment') return 'התאמה';
    return type;
  };

  const handleAddCredit = async () => {
    const amount = parseFloat(addCreditAmount);
    if (isNaN(amount) || amount === 0) { toast.error('יש להזין סכום תקין'); return; }
    setAddCreditSaving(true);
    try {
      const res = await fetch(`/api/customers/${id}/credit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          סכום: Math.round(amount * 100) / 100,
          סוג: addCreditType,
          סיבה: addCreditReason.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setCreditTransactions(prev => [json.data, ...prev]);
      setCreditBalance(prev => Math.round((prev + json.data.סכום) * 100) / 100);
      setShowAddCreditModal(false);
      setAddCreditAmount('');
      setAddCreditReason('');
      toast.success('זיכוי הוסף בהצלחה');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בהוספת זיכוי');
    } finally {
      setAddCreditSaving(false);
    }
  };

  if (loading) return <PageLoading />;

  if (!customer) return (
    <div className="max-w-6xl">
      <Link href="/customers" className="flex items-center gap-1 text-sm mb-6 hover:underline" style={{ color: '#8A7664' }}>
        <IconChevronLeft className="w-4 h-4 rtl-flip" />
        חזרה לרשימת לקוחות
      </Link>
      <div className="rounded-2xl border p-12 text-center bg-white" style={{ borderColor: '#E8DED2' }}>
        <div className="h-12 w-12 rounded-xl mx-auto mb-4 flex items-center justify-center" style={{ backgroundColor: '#F5EFE8', color: '#C6A77D' }}>
          <IUser />
        </div>
        <h2 className="text-lg font-semibold mb-1" style={{ color: '#3A2A1A' }}>לא נמצא לקוח</h2>
        <p className="text-sm mb-4" style={{ color: '#8A7664' }}>המזהה המבוקש: <span className="font-mono">{id}</span></p>
        <Link href="/customers">
          <Button variant="outline" size="sm">חזרה לרשימה</Button>
        </Link>
      </div>
    </div>
  );

  /* ── derived stats ── */
  const completedOrders = customer.הזמנות.filter(o => o.סטטוס_הזמנה === 'הושלמה בהצלחה');
  const totalSpend = completedOrders.reduce((s, o) => s + (o.סך_הכל_לתשלום || 0), 0);
  // Same balance the order page shows: VAT added for business customers,
  // minus what was already paid; cancelled orders and drafts don't count.
  const pendingBalance = +customer.הזמנות
    .filter(o => (o.סטטוס_תשלום === 'ממתין' || o.סטטוס_תשלום === 'חלקי')
      && o.סטטוס_הזמנה !== 'בוטלה' && o.סטטוס_הזמנה !== 'טיוטה')
    .reduce((s, o) => s + balanceShown(
      Number(o.סך_הכל_לתשלום) || 0,
      (o as Order & { תשלומים?: PaymentLike[] }).תשלומים,
      vatAddedOnTop(customer.סוג_לקוח, o.סוג_הזמנה),
    ), 0)
    .toFixed(2);

  const chosenOrders = customer.הזמנות.filter(o => selectedOrders.has(o.id));
  const allOrdersChosen = customer.הזמנות.length > 0 && chosenOrders.length === customer.הזמנות.length;
  const invoicedOrders = new Set(customer.חשבוניות.filter(i => isTaxDocument(i.סוג_מסמך)).map(i => i.הזמנה_id));

  const whatsappLink = customer.טלפון
    ? `https://wa.me/972${customer.טלפון.replace(/^0/, '').replace(/-/g, '')}`
    : null;

  const sideTabs = [
    { key: 'invoices', label: 'חשבוניות', count: customer.חשבוניות.length },
    { key: 'files',    label: 'קבצים',    count: customer.קבצים.length },
    { key: 'notes',    label: 'הערות' },
    { key: 'credit',   label: 'זיכויים',  count: creditTransactions.length },
  ];

  return (
    <>
    {ordersModalOpen && (
      <CustomerOrdersModal customer={customer} onClose={() => setOrdersModalOpen(false)} onIssued={reloadCustomer} />
    )}
    {bulkEditOpen && (
      <BulkOrdersEditModal
        orders={chosenOrders}
        onClose={() => setBulkEditOpen(false)}
        onSaved={reloadCustomer}
        onDone={() => { setBulkEditOpen(false); setSelectedOrders(new Set()); }}
      />
    )}
    <div className="max-w-6xl space-y-6">

      {/* ── 1. back link ── */}
      <Link
        href="/customers"
        className="inline-flex items-center gap-1.5 text-sm hover:underline"
        style={{ color: '#8A7664' }}
      >
        <IconChevronLeft className="w-4 h-4 rtl-flip" />
        חזרה לרשימת לקוחות
      </Link>

      {/* ── edit form ── */}
      {editing && (
        <Card>
          <CardHeader>
            <CardTitle>עריכת פרטי לקוח</CardTitle>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleSave} loading={saving}>שמור</Button>
              <Button variant="outline" size="sm" onClick={() => setEditing(false)}>ביטול</Button>
            </div>
          </CardHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="שם פרטי"     value={editForm.שם_פרטי  || ''} onChange={e => setEditForm(p => ({ ...p, שם_פרטי:  e.target.value }))} />
            <Input label="שם משפחה"    value={editForm.שם_משפחה || ''} onChange={e => setEditForm(p => ({ ...p, שם_משפחה: e.target.value }))} />
            <Input label="טלפון"       value={editForm.טלפון    || ''} onChange={e => setEditForm(p => ({ ...p, טלפון:    e.target.value }))} />
            <Input label="אימייל"      value={editForm.אימייל   || ''} onChange={e => setEditForm(p => ({ ...p, אימייל:   e.target.value }))} />
            <Input label="מספר זהות"   value={editForm.מספר_זהות || ''} onChange={e => setEditForm(p => ({ ...p, מספר_זהות: e.target.value }))} />
            <Select label="סוג לקוח"   value={editForm.סוג_לקוח || 'פרטי'} onChange={e => setEditForm(p => ({ ...p, סוג_לקוח: e.target.value as Customer['סוג_לקוח'] }))}>
              {(['פרטי', 'חוזר', 'עסקי - קבוע', 'עסקי - כמות', 'בארטר'] as const).map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
            <Input label="אחוז הנחה (%)" type="number" value={editForm.אחוז_הנחה ?? 0} onChange={e => setEditForm(p => ({ ...p, אחוז_הנחה: Number(e.target.value) }))} />
            {/* לקוח חו"ל — every document for this customer is issued VAT-free. */}
            <label className="sm:col-span-2 flex items-start gap-2 cursor-pointer rounded-lg px-3 py-2.5"
              style={{ backgroundColor: editForm.פטור_ממעמ ? '#FBF0E4' : '#FAF7F0', border: `1px solid ${editForm.פטור_ממעמ ? '#EDCF98' : '#E8DED2'}` }}>
              <input
                type="checkbox"
                checked={editForm.פטור_ממעמ === true}
                onChange={e => setEditForm(p => ({ ...p, פטור_ממעמ: e.target.checked }))}
                className="mt-0.5 h-4 w-4 cursor-pointer"
              />
              <span className="text-[13px] leading-5" style={{ color: '#2B1A10' }}>
                לקוח חו״ל — פטור ממע״מ
                <span className="block text-[11.5px]" style={{ color: '#9B7A5A' }}>
                  חשבוניות וקבלות ללקוח זה יופקו ללא מע״מ כלל. סכום ההזמנה נשאר כפי שנרשם.
                </span>
              </span>
            </label>
            <div className="col-span-2">
              <Input label="מקור הגעה" value={editForm.מקור_הגעה || ''} onChange={e => setEditForm(p => ({ ...p, מקור_הגעה: e.target.value }))} />
            </div>
            {/* Saved address (migration 022). When set, fills delivery orders automatically. */}
            <Input label="עיר" value={editForm.עיר || ''} onChange={e => setEditForm(p => ({ ...p, עיר: e.target.value }))} />
            <div /> {/* spacer to keep the grid aligned */}
            <div className="col-span-2">
              <Textarea label="כתובת" value={editForm.כתובת || ''} onChange={e => setEditForm(p => ({ ...p, כתובת: e.target.value }))} rows={2} />
            </div>
            <div className="col-span-2">
              <Input label="הערות לכתובת (קומה, דלת, קוד שער…)" value={editForm.הערות_כתובת || ''} onChange={e => setEditForm(p => ({ ...p, הערות_כתובת: e.target.value }))} />
            </div>
            <div className="col-span-2">
              <Textarea label="הערות" value={editForm.הערות || ''} onChange={e => setEditForm(p => ({ ...p, הערות: e.target.value }))} rows={2} />
            </div>
          </div>
        </Card>
      )}

      {/* ── 2. hero card ── */}
      <div
        className="rounded-2xl bg-white border p-6"
        style={{ borderColor: '#E8DED2', boxShadow: '0 2px 12px rgba(58,42,26,0.05)' }}
      >
        {/* Row 1: avatar + name/tags | action buttons */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            {/* avatar — business logo or customer initial */}
            <div
              className="rounded-full flex items-center justify-center flex-shrink-0 overflow-hidden"
              style={{
                width: '72px', height: '72px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E8DED2',
                boxShadow: '0 2px 10px rgba(58,42,26,0.08)',
                padding: businessLogoUrl ? '6px' : '0',
              }}
            >
              {businessLogoUrl ? (
                <img
                  src={businessLogoUrl}
                  alt="לוגו"
                  style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: '50%' }}
                />
              ) : (
                <span style={{ fontSize: '1.75rem', fontWeight: 700, color: '#8B5E34', lineHeight: 1 }}>
                  {customer.שם_פרטי?.charAt(0) || '?'}
                </span>
              )}
            </div>

            {/* name + badges */}
            <div className="min-w-0">
              <h1
                className="font-bold leading-tight"
                style={{ color: '#3A2A1A', fontSize: '1.5rem', letterSpacing: '-0.02em' }}
              >
                {customer.שם_פרטי} {customer.שם_משפחה}
              </h1>
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                <StatusPill label={customer.סוג_לקוח} color={customer.סוג_לקוח} />
                {customer.סטטוס_לקוח && (
                  <StatusPill label={customer.סטטוס_לקוח} color={customer.סטטוס_לקוח} />
                )}
              </div>
            </div>
          </div>

          {/* action buttons */}
          <div className="flex flex-wrap gap-2 flex-shrink-0">
            <button
              onClick={() => setEditing(e => !e)}
              className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium border transition-all"
              style={{ borderColor: '#E8DED2', color: '#5C4A38', fontSize: '13px', backgroundColor: '#fff' }}
              onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#FAF7F2')}
              onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#fff')}
            >
              <IconEdit className="w-3.5 h-3.5" />
              ערוך פרטים
            </button>
            {whatsappLink && (
              <a
                href={whatsappLink}
                target="_blank"
                rel="noopener noreferrer"
                className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium transition-all hover:brightness-105"
                style={{ backgroundColor: '#25D366', color: '#fff', fontSize: '13px' }}
              >
                <IconWhatsApp className="w-3.5 h-3.5" />
                WhatsApp
              </a>
            )}
            {customer.אימייל && (
              <a
                href={`mailto:${customer.אימייל}`}
                className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium border transition-all"
                style={{ borderColor: '#E8DED2', color: '#5C4A38', fontSize: '13px', backgroundColor: '#fff' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#FAF7F2')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#fff')}
              >
                <IMail className="w-3.5 h-3.5" />
                מייל
              </a>
            )}
            <Link href={`/orders/new?customerId=${id}`}>
              <button
                className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium transition-all"
                style={{ backgroundColor: '#8B5E34', color: '#fff', fontSize: '13px' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#7A5230')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#8B5E34')}
              >
                <IconPlus className="w-3.5 h-3.5" />
                הזמנה חדשה
              </button>
            </Link>
            {customer.הזמנות.length === 0 && (
              <button
                onClick={handleDelete}
                className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium border transition-all"
                style={{ borderColor: '#FECACA', color: '#8A3228', fontSize: '13px', backgroundColor: '#fff' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#FDF2F0')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#fff')}
              >
                מחק
              </button>
            )}
          </div>
        </div>

        {/* Divider */}
        <div style={{ height: '1px', backgroundColor: '#F0EAE0', margin: '20px 0' }} />

        {/* Row 2: contact info */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" style={{ gap: '8px' }}>
          {customer.טלפון && (
            <a
              href={`tel:${customer.טלפון}`}
              style={{
                display: 'flex', alignItems: 'center', gap: '10px',
                padding: '10px 12px', borderRadius: '12px',
                border: '1px solid #E8DED2', backgroundColor: '#FFFCF8',
                textDecoration: 'none', transition: 'border-color 0.15s, background-color 0.15s',
              }}
              onMouseEnter={e => {
                e.currentTarget.style.borderColor = '#C6A77D';
                e.currentTarget.style.backgroundColor = '#FEF8F0';
              }}
              onMouseLeave={e => {
                e.currentTarget.style.borderColor = '#E8DED2';
                e.currentTarget.style.backgroundColor = '#FFFCF8';
              }}
            >
              <span style={{ color: '#8B5E34', lineHeight: 1, flexShrink: 0 }}>
                <IPhone className="w-4 h-4" />
              </span>
              <span className="flex flex-col" style={{ gap: '1px' }}>
                <span style={{ fontSize: '11px', fontWeight: 500, color: '#B0A090', letterSpacing: '0.04em' }}>טלפון</span>
                <span dir="ltr" style={{ fontSize: '17px', fontWeight: 700, color: '#3A2A1A', letterSpacing: '0.01em', lineHeight: 1.2 }}>
                  {customer.טלפון}
                </span>
              </span>
            </a>
          )}
          {customer.אימייל && (
            <a
              href={`mailto:${customer.אימייל}`}
              style={{
                display: 'flex', alignItems: 'center', gap: '10px',
                padding: '10px 12px', borderRadius: '12px',
                border: '1px solid #E8DED2', backgroundColor: '#FFFCF8',
                textDecoration: 'none', transition: 'border-color 0.15s, background-color 0.15s',
              }}
              onMouseEnter={e => {
                e.currentTarget.style.borderColor = '#C6A77D';
                e.currentTarget.style.backgroundColor = '#FEF8F0';
              }}
              onMouseLeave={e => {
                e.currentTarget.style.borderColor = '#E8DED2';
                e.currentTarget.style.backgroundColor = '#FFFCF8';
              }}
            >
              <span style={{ color: '#C6A77D', lineHeight: 1, flexShrink: 0 }}>
                <IMail className="w-4 h-4" />
              </span>
              <span className="flex flex-col" style={{ gap: '1px', minWidth: 0 }}>
                <span style={{ fontSize: '11px', fontWeight: 500, color: '#B0A090', letterSpacing: '0.04em' }}>מייל</span>
                <span dir="ltr" style={{ fontSize: '14px', fontWeight: 500, color: '#5C4A38', lineHeight: 1.2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {customer.אימייל}
                </span>
              </span>
            </a>
          )}
          {customer.מקור_הגעה && (
            <div
              style={{
                display: 'flex', alignItems: 'center', gap: '10px',
                padding: '10px 12px', borderRadius: '12px',
                border: '1px solid #E8DED2', backgroundColor: '#FFFCF8',
              }}
            >
              <span style={{ color: '#C6A77D', lineHeight: 1, flexShrink: 0 }}>
                <IMap className="w-4 h-4" />
              </span>
              <span className="flex flex-col" style={{ gap: '1px' }}>
                <span style={{ fontSize: '11px', fontWeight: 500, color: '#B0A090', letterSpacing: '0.04em' }}>מקור הגעה</span>
                <span style={{ fontSize: '14px', fontWeight: 400, color: '#8A7664', lineHeight: 1.2 }}>
                  {customer.מקור_הגעה}
                </span>
              </span>
            </div>
          )}
          <div
            style={{
              display: 'flex', alignItems: 'center', gap: '10px',
              padding: '10px 12px', borderRadius: '12px',
              border: '1px solid #E8DED2', backgroundColor: '#FFFCF8',
            }}
          >
            <span style={{ color: '#C6A77D', lineHeight: 1, flexShrink: 0 }}>
              <ICalendar className="w-4 h-4" />
            </span>
            <span className="flex flex-col" style={{ gap: '1px' }}>
              <span style={{ fontSize: '11px', fontWeight: 500, color: '#B0A090', letterSpacing: '0.04em' }}>לקוח מאז</span>
              <span style={{ fontSize: '14px', fontWeight: 400, color: '#8A7664', lineHeight: 1.2 }}>
                {formatDate(customer.תאריך_יצירה)}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* ── 3. activity stats ── */}
      <div>
        <SectionHeader
          icon={<ITrend className="w-4 h-4" />}
          title="סיכום פעילות"
        />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            icon={<ICart className="w-4 h-4" />}
            label="הזמנות"
            value={customer.הזמנות.length}
            hint={`${completedOrders.length} הושלמו`}
            tone="primary"
          />
          <StatCard
            icon={<ITrend className="w-4 h-4" />}
            label="סה״כ הוצאות"
            value={formatCurrency(totalSpend)}
            tone="success"
          />
          <StatCard
            icon={<IFile className="w-4 h-4" />}
            label="חשבוניות"
            value={customer.חשבוניות.length}
            tone="info"
          />
          <StatCard
            icon={<ICard className="w-4 h-4" />}
            label="יתרה לתשלום"
            value={formatCurrency(pendingBalance)}
            hint="כולל מע״מ"
            tone={pendingBalance > 0 ? 'warning' : 'success'}
          />
        </div>
      </div>

      {/* ── 3b. credit balance ── */}
      <div
        className="rounded-2xl p-5 bg-white"
        style={{ border: '1px solid #E8DED2', boxShadow: '0 2px 8px rgba(58,42,26,0.04)' }}
      >
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div style={{ color: '#C6A77D' }}>
              <IWallet className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-medium" style={{ color: '#8A7664' }}>יתרת זיכוי</p>
              <p
                className="text-2xl font-bold tabular-nums leading-none mt-0.5"
                style={{ color: creditBalance > 0 ? '#2D6648' : '#3A2A1A', letterSpacing: '-0.02em' }}
              >
                {formatCurrency(creditBalance)}
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowAddCreditModal(true)}
            className="h-9 px-4 rounded-lg flex items-center gap-1.5 font-medium transition-all"
            style={{ backgroundColor: '#8B5E34', color: '#fff', fontSize: '13px' }}
            onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#7A5230')}
            onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#8B5E34')}
          >
            <IconPlus className="w-3.5 h-3.5" />
            הוספת זיכוי
          </button>
        </div>
      </div>

      {/* ── 4. main grid ── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* left: customer details */}
        <Card>
          <SectionHeader
            icon={
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
              </svg>
            }
            title="פרטי לקוח"
          />
          <dl className="space-y-0 divide-y" style={{ '--tw-divide-opacity': 1 } as React.CSSProperties}>
            {[
              { label: 'סוג לקוח',    value: customer.סוג_לקוח,                                  pill: true  },
              { label: 'סטטוס',       value: customer.סטטוס_לקוח || '—',                         pill: !!customer.סטטוס_לקוח },
              { label: 'הנחה קבועה',  value: customer.אחוז_הנחה ? `${customer.אחוז_הנחה}%` : '—', icon: <ITag className="w-3 h-3 inline ml-1" /> },
              { label: 'מקור',        value: customer.מקור_הגעה || '—' },
              { label: 'מספר זהות',   value: customer.מספר_זהות || '—' },
              { label: 'מע״מ',         value: customer.פטור_ממעמ ? 'פטור — לקוח חו״ל' : 'רגיל' },
              { label: 'מזהה לקוח',   value: customer.id,                                         mono: true  },
            ].map(row => (
              <div key={row.label} className="flex items-center justify-between py-2.5" style={{ borderColor: '#F0EAE0' }}>
                <dt className="text-xs flex items-center" style={{ color: '#8A7664' }}>
                  {row.icon}{row.label}
                </dt>
                <dd className="text-xs font-medium" style={{ color: '#3A2A1A' }}>
                  {row.pill
                    ? <StatusPill label={row.value as string} color={row.value as string} />
                    : row.mono
                    ? <span dir="ltr" className="font-mono text-xs px-1.5 py-0.5 rounded" style={{ backgroundColor: '#F5F0E8', color: '#5C4A38' }}>{String(row.value).slice(0, 12)}…</span>
                    : row.value
                  }
                </dd>
              </div>
            ))}
          </dl>
          {/* Saved address (migration 022). Only rendered when at least one
              field is set — silent absence for customers without an address. */}
          {(customer.כתובת || customer.עיר || customer.הערות_כתובת) && (
            <div className="mt-3 pt-3" style={{ borderTop: '1px solid #F0EAE0' }}>
              <p className="text-[11px] uppercase tracking-wider mb-1.5" style={{ color: '#8A7664' }}>כתובת שמורה</p>
              <div className="text-xs leading-relaxed space-y-0.5" style={{ color: '#3A2A1A' }}>
                {customer.כתובת && <div>{customer.כתובת}{customer.עיר ? `, ${customer.עיר}` : ''}</div>}
                {!customer.כתובת && customer.עיר && <div>{customer.עיר}</div>}
                {customer.הערות_כתובת && <div style={{ color: '#8A7664' }}>{customer.הערות_כתובת}</div>}
              </div>
            </div>
          )}
        </Card>

        {/* right: orders — all orders belonging to this customer, sorted
            newest-first by the API (order by תאריך_יצירה desc, filtered by
            לקוח_id). Includes historical / completed / archived orders — no
            status filtering here, so the archive and every other existing
            screen keep working unchanged since this is a read-only view
            sourced from the same table. All orders render at once inside a
            fixed-height scroll container (sticky header) instead of a
            "show more" click, per user request. */}
        <div className="lg:col-span-2 space-y-6">
          <Card>
            <SectionHeader
              icon={<ICart className="w-4 h-4" />}
              title="הזמנות"
              subtitle={`${customer.הזמנות.length} הזמנות בסך הכל, כולל הזמנות שהושלמו וארכיון`}
              action={
                <div className="flex flex-wrap justify-end gap-2">
                  {customer.הזמנות.length > 0 && (
                    <Button size="sm" variant="outline" onClick={() => setOrdersModalOpen(true)}>
                      <IFile className="w-3.5 h-3.5" />
                      סיכום / חשבונית מרוכזת
                    </Button>
                  )}
                  <Link href={`/orders/new?customerId=${id}`}>
                    <Button size="sm" variant="outline">
                      <IconPlus className="w-3.5 h-3.5" />
                      הזמנה
                    </Button>
                  </Link>
                </div>
              }
            />
            {customer.הזמנות.length === 0 ? (
              <EmptyState
                icon={<ICart className="w-5 h-5" />}
                title="אין הזמנות עדיין"
                text="לחיצה על 'הזמנה' תפתח הזמנה חדשה עבור לקוח זה"
                action={
                  <Link href={`/orders/new?customerId=${id}`}>
                    <Button size="sm">
                      <IconPlus className="w-3.5 h-3.5" />
                      הזמנה חדשה
                    </Button>
                  </Link>
                }
              />
            ) : (
              <>
              <div className="mb-2 flex min-h-[44px] flex-wrap items-center justify-between gap-2">
                <p className="text-xs" style={{ color: '#8A7664' }}>
                  {chosenOrders.length === 0
                    ? 'אפשר לסמן כמה הזמנות ולעדכן את כולן יחד'
                    : `נבחרו ${chosenOrders.length} הזמנות`}
                </p>
                {chosenOrders.length > 0 && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => setBulkEditOpen(true)}>עדכון מרוכז</Button>
                    <Button size="sm" variant="outline" onClick={() => setSelectedOrders(new Set())}>ניקוי בחירה</Button>
                  </div>
                )}
              </div>
              <div className="overflow-x-auto overflow-y-auto -mx-1" style={{ maxHeight: '420px' }}>
                <table className="w-full border-collapse">
                  <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                    <tr style={{ borderBottom: '1px solid #F0EAE0', backgroundColor: '#fff' }}>
                      <th className="w-10 px-2" style={{ backgroundColor: '#fff' }}>
                        <label className="flex h-10 w-8 cursor-pointer items-center justify-center">
                          <input
                            type="checkbox" className="h-4 w-4 accent-[#8B5E34]" aria-label="בחירת כל ההזמנות"
                            checked={allOrdersChosen}
                            onChange={() => setSelectedOrders(allOrdersChosen ? new Set() : new Set(customer.הזמנות.map(o => o.id)))}
                          />
                        </label>
                      </th>
                      {['מספר הזמנה', 'תאריך', 'סכום', 'סטטוס', 'תשלום', 'חשבונית', ''].map(h => (
                        <th
                          key={h}
                          className="px-3 py-2.5 text-right text-xs font-medium uppercase tracking-wide"
                          style={{ color: '#8A7664', backgroundColor: '#fff' }}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {customer.הזמנות.map(o => (
                      <tr
                        key={o.id}
                        className="transition-colors cursor-pointer border-b"
                        style={{ borderColor: '#F0EAE0' }}
                        onClick={() => router.push(`/orders/${o.id}`)}
                        onMouseEnter={e => (e.currentTarget as HTMLTableRowElement).style.backgroundColor = '#FAF7F2'}
                        onMouseLeave={e => (e.currentTarget as HTMLTableRowElement).style.backgroundColor = ''}
                      >
                        <td className="px-2" onClick={e => e.stopPropagation()}>
                          <label className="flex h-10 w-8 cursor-pointer items-center justify-center">
                            <input
                              type="checkbox" className="h-4 w-4 accent-[#8B5E34]" aria-label={`בחירת הזמנה ${o.מספר_הזמנה}`}
                              checked={selectedOrders.has(o.id)} onChange={() => toggleOrder(o.id)}
                            />
                          </label>
                        </td>
                        <td className="px-3 py-3 font-mono text-xs font-semibold" style={{ color: '#8B5E34' }}>
                          {o.מספר_הזמנה}
                        </td>
                        <td className="px-3 py-3 text-xs" style={{ color: '#5C4A38' }}>
                          {o.תאריך_אספקה ? formatDate(o.תאריך_אספקה) : formatDate(o.תאריך_יצירה)}
                        </td>
                        <td className="px-3 py-3 font-semibold text-xs" style={{ color: '#3A2A1A' }}>
                          {formatCurrency(o.סך_הכל_לתשלום)}
                        </td>
                        <td className="px-3 py-3" onClick={e => e.stopPropagation()}>
                          <select
                            value={o.סטטוס_הזמנה}
                            disabled={statusSavingId === o.id}
                            onChange={e => changeOrderStatus(o.id, e.target.value)}
                            title="שינוי סטטוס הזמנה"
                            className="text-xs rounded-full px-2 py-0.5 border bg-white cursor-pointer focus:outline-none disabled:opacity-50"
                            style={{ borderColor: '#E8DED2', color: '#3A2A1A' }}
                          >
                            {(ORDER_STATUSES.includes(o.סטטוס_הזמנה) ? ORDER_STATUSES : [o.סטטוס_הזמנה, ...ORDER_STATUSES]).map(st => (
                              <option key={st} value={st}>{st}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-3 text-xs" style={{ color: '#5C4A38' }}>
                          {o.סטטוס_תשלום}
                          {o.אופן_תשלום && <span className="block" style={{ color: '#8A7664' }}>{o.אופן_תשלום}</span>}
                        </td>
                        <td className="px-3 py-3 text-xs" style={{ color: invoicedOrders.has(o.id) ? '#2D6648' : '#8A7664' }}>
                          {invoicedOrders.has(o.id) ? 'יצאה' : 'לא יצאה'}
                        </td>
                        <td className="px-3 py-3">
                          <span style={{ color: '#C6A77D' }}><IEye className="w-3.5 h-3.5" /></span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </Card>
        </div>
      </div>

      {/* communication — full width, untouched */}
      <CustomerCommunication
        customerId={id}
        phone={customer.טלפון}
        email={customer.אימייל}
        history={customer.תיעוד_תקשורת || []}
        onSend={log => setCustomer(prev => prev ? { ...prev, תיעוד_תקשורת: [log, ...prev.תיעוד_תקשורת] } : prev)}
      />

      {/* ── 5. secondary tabs ── */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 pt-4">
          <Tabs tabs={sideTabs} activeTab={sideTab} onChange={k => setSideTab(k as SideTab)} />
        </div>
        <div className="p-5">

          {/* invoices */}
          {sideTab === 'invoices' && (
            customer.חשבוניות.length === 0 ? (
              <EmptyState icon={<IFile className="w-5 h-5" />} title="אין חשבוניות" />
            ) : (
              <div className="space-y-1.5">
                {customer.חשבוניות.map(inv => (
                  <div
                    key={inv.id}
                    className="flex justify-between items-center px-3 py-2.5 rounded-lg border"
                    style={{ borderColor: '#F0EAE0', backgroundColor: '#F8F6F2' }}
                  >
                    <div className="flex items-center gap-3">
                      <span className="font-mono font-semibold text-xs" style={{ color: '#5C4A38' }}>
                        #{inv.מספר_חשבונית}
                      </span>
                      <span className="text-xs" style={{ color: '#B0A090' }}>{formatDate(inv.תאריך_יצירה)}</span>
                      <span
                        className="text-xs px-1.5 py-0.5 rounded-full font-medium"
                        style={{
                          backgroundColor: inv.סטטוס === 'הופקה' ? '#E4EEE8' : '#FBF5E6',
                          color: inv.סטטוס === 'הופקה' ? '#15803D' : '#E65100',
                        }}
                      >
                        {inv.סטטוס}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-xs" style={{ color: '#3A2A1A' }}>{formatCurrency(inv.סכום)}</span>
                      <button
                        onClick={() => openInvoiceView(inv)}
                        className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors"
                        style={{ backgroundColor: '#F5EFE7', color: '#8B5E34', border: '1px solid #E8DED2' }}
                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#EDE5D8')}
                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = '#F5EFE7')}
                      >
                        <IEye className="w-3 h-3" />
                        צפייה
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* files */}
          {sideTab === 'files' && (
            customer.קבצים.length === 0 ? (
              <EmptyState icon={<IFile className="w-5 h-5" />} title="אין קבצים" />
            ) : (
              <div className="space-y-1">
                {customer.קבצים.map(f => (
                  <a
                    key={f.id}
                    href={f.file_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors border border-transparent"
                    style={{ color: '#5C4A38' }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#FAF7F2')}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <span style={{ color: '#C6A77D' }}><IFile className="w-4 h-4 flex-shrink-0" /></span>
                    <span className="text-xs flex-1">{f.file_name}</span>
                    <span className="text-xs" style={{ color: '#B0A090' }}>{formatDate(f.uploaded_at)}</span>
                  </a>
                ))}
              </div>
            )
          )}

          {/* notes */}
          {sideTab === 'notes' && (
            customer.הערות ? (
              <p className="text-sm whitespace-pre-wrap leading-relaxed" style={{ color: '#5C4A38' }}>{customer.הערות}</p>
            ) : (
              <EmptyState
                icon={
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
                  </svg>
                }
                title="אין הערות"
                text='לחץ על "עריכה" להוספת הערות'
              />
            )
          )}

          {/* credit history */}
          {sideTab === 'credit' && (
            creditLoading ? (
              <p className="text-sm text-center py-6" style={{ color: '#8A7664' }}>טוען...</p>
            ) : creditTransactions.length === 0 ? (
              <EmptyState
                icon={<IWallet className="w-5 h-5" />}
                title="אין היסטוריית זיכויים"
                text='לחיצה על "הוספת זיכוי" תתחיל את היסטוריית הזיכויים'
                action={
                  <Button size="sm" onClick={() => setShowAddCreditModal(true)}>
                    <IconPlus className="w-3.5 h-3.5" />
                    הוסף זיכוי ראשון
                  </Button>
                }
              />
            ) : (
              <div className="space-y-2">
                {creditTransactions.map(tx => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between px-3 py-2.5 rounded-lg border"
                    style={{ borderColor: '#F0EAE0', backgroundColor: '#F8F6F2' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-medium flex-shrink-0"
                        style={{
                          backgroundColor: tx.סוג === 'credit_used' ? '#FEE2E2' : '#E4EEE8',
                          color: tx.סוג === 'credit_used' ? '#8A3228' : '#2D6648',
                        }}
                      >
                        {creditTypeLabel(tx.סוג)}
                      </span>
                      <span className="text-xs flex-shrink-0" style={{ color: '#B0A090' }}>{formatDate(tx.תאריך_יצירה)}</span>
                      {tx.סיבה && (
                        <span className="text-xs truncate" style={{ color: '#8A7664' }}>{tx.סיבה}</span>
                      )}
                    </div>
                    <span
                      className="font-semibold text-sm flex-shrink-0 mr-2"
                      style={{ color: tx.סכום > 0 ? '#2D6648' : '#8A3228' }}
                    >
                      {tx.סכום > 0 ? '+' : ''}{formatCurrency(tx.סכום)}
                    </span>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      </Card>
    </div>
    {/* ── Add credit modal ── */}
    {showAddCreditModal && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center"
        style={{ backgroundColor: 'rgba(30,18,8,0.55)' }}
        onClick={() => setShowAddCreditModal(false)}
      >
        <div
          className="relative bg-white rounded-2xl overflow-hidden"
          style={{ width: 'min(420px, 96vw)', boxShadow: '0 24px 80px rgba(30,18,8,0.28)', border: '1px solid #E8DED2' }}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: '#F0EAE0', backgroundColor: '#F8F6F2' }}>
            <span className="font-semibold text-sm" style={{ color: '#3A2A1A' }}>הוספת זיכוי ללקוח</span>
            <button
              onClick={() => setShowAddCreditModal(false)}
              className="flex items-center justify-center w-7 h-7 rounded-lg transition-colors"
              style={{ color: '#8A7664' }}
              onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#F5EFE7')}
              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
            >
              <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="p-5 space-y-4">
            <div>
              <label className="block text-xs font-medium mb-2" style={{ color: '#8A7664' }}>סוג פעולה</label>
              <div className="flex gap-2">
                {([
                  { key: 'credit_added' as const,     label: 'הוסף זיכוי'              },
                  { key: 'credit_adjustment' as const, label: 'התאמה (חיובי / שלילי)'  },
                ]).map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setAddCreditType(opt.key)}
                    className="px-3 py-1.5 text-xs font-medium rounded-full border transition-colors"
                    style={addCreditType === opt.key
                      ? { backgroundColor: '#8B5E34', color: '#fff', borderColor: '#8B5E34' }
                      : { backgroundColor: '#fff', color: '#6B4A2D', borderColor: '#DDD0BC' }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <Input
              label={addCreditType === 'credit_adjustment' ? 'סכום (שלילי = ניכוי)' : 'סכום (₪)'}
              type="number"
              value={addCreditAmount}
              onChange={e => setAddCreditAmount(e.target.value)}
              step={0.01}
            />
            <Input
              label="סיבה (אופציונלי)"
              value={addCreditReason}
              onChange={e => setAddCreditReason(e.target.value)}
              placeholder="למשל: פיצוי על הזמנה, מתנה..."
            />
          </div>
          <div className="px-5 pb-5 flex gap-2">
            <Button onClick={handleAddCredit} loading={addCreditSaving} className="flex-1">הוסף זיכוי</Button>
            <Button variant="outline" onClick={() => setShowAddCreditModal(false)} className="flex-1">ביטול</Button>
          </div>
        </div>
      </div>
    )}

    {/* ── Invoice viewer modal ── */}
    {invoiceView && (() => {
      const morningUrl = getMorningViewUrl(invoiceView.קישור_חשבונית);
      return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center"
          style={{ backgroundColor: 'rgba(30,18,8,0.55)' }}
          onClick={() => setInvoiceView(null)}
        >
          <div
            className="relative flex flex-col rounded-2xl overflow-hidden"
            style={{ width: 'min(680px, 96vw)', maxHeight: '90vh', backgroundColor: '#FFFFFF', boxShadow: '0 24px 80px rgba(30,18,8,0.28)' }}
            onClick={e => e.stopPropagation()}
          >
            {/* modal header */}
            <div className="flex items-center justify-between px-5 py-3 flex-shrink-0" style={{ borderBottom: '1px solid #F0EAE0', backgroundColor: '#F8F6F2' }}>
              <div className="flex items-center gap-2">
                <span style={{ color: '#C6A77D' }}><IFile className="w-4 h-4" /></span>
                <span className="font-semibold text-sm" style={{ color: '#3A2A1A' }}>חשבונית #{invoiceView.מספר_חשבונית}</span>
              </div>
              <div className="flex items-center gap-2">
                {morningUrl && (
                  <a href={morningUrl} target="_blank" rel="noopener noreferrer"
                    className="text-xs px-2.5 py-1.5 rounded-lg border transition-colors"
                    style={{ color: '#8A7664', borderColor: '#E8DED2', backgroundColor: 'transparent' }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#FAF7F2')}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >פתח ב-Morning ↗</a>
                )}
                <button onClick={() => setInvoiceView(null)}
                  className="flex items-center justify-center w-7 h-7 rounded-lg transition-colors"
                  style={{ color: '#8A7664' }}
                  onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#F5EFE7')}
                  onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                >
                  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            </div>

            {/* document content */}
            <div className="flex-1 overflow-y-auto" style={{ backgroundColor: '#F5F1EB' }}>
              {invoiceLoading ? (
                <div className="flex items-center justify-center h-48">
                  <span className="text-sm" style={{ color: '#8A7664' }}>טוען...</span>
                </div>
              ) : (
                <div className="p-6" dir="rtl">
                  <div className="bg-white rounded-xl p-7" style={{ border: '1px solid #E8DED2', boxShadow: '0 2px 12px rgba(58,42,26,0.06)' }}>

                    {/* document title row */}
                    <div className="flex justify-between items-start mb-5">
                      <div>
                        <div className="text-lg font-bold" style={{ color: '#2B1A10' }}>עדי שוקולד</div>
                        <div className="text-xs" style={{ color: '#8A7664' }}>Adi Chocolate Boutique</div>
                      </div>
                      <div className="text-right">
                        <div className="text-base font-bold" style={{ color: '#2B1A10' }}>חשבונית מס / קבלה</div>
                        <div className="text-sm mt-1" style={{ color: '#5C4A38' }}>מספר: <strong>#{invoiceView.מספר_חשבונית}</strong></div>
                        <div className="text-xs mt-0.5" style={{ color: '#8A7664' }}>תאריך: {formatDate(invoiceView.תאריך_יצירה)}</div>
                      </div>
                    </div>

                    <div style={{ borderTop: '2px solid #C6A77D', marginBottom: '20px' }} />

                    {/* customer */}
                    <div className="mb-5 p-3 rounded-lg" style={{ backgroundColor: '#FAF7F2', border: '1px solid #F0EAE0' }}>
                      <div className="text-xs font-semibold mb-1.5" style={{ color: '#8A7664' }}>פרטי לקוח</div>
                      <div className="font-medium text-sm" style={{ color: '#2B1A10' }}>{customer?.שם_פרטי} {customer?.שם_משפחה}</div>
                      {customer?.טלפון && <div className="text-xs mt-0.5" style={{ color: '#5C4A38' }}>טלפון: {customer.טלפון}</div>}
                      {customer?.אימייל && <div className="text-xs" style={{ color: '#5C4A38' }}>דוא&quot;ל: {customer.אימייל}</div>}
                    </div>

                    {/* items */}
                    <div className="mb-5">
                      <div className="text-xs font-semibold mb-2" style={{ color: '#8A7664' }}>פירוט מוצרים</div>
                      <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
                        <thead>
                          <tr style={{ backgroundColor: '#F5EFE7' }}>
                            <th className="py-2 px-3 text-right font-semibold" style={{ color: '#5C4A38', borderBottom: '1px solid #E8DED2' }}>תיאור</th>
                            <th className="py-2 px-3 text-center font-semibold" style={{ color: '#5C4A38', borderBottom: '1px solid #E8DED2', width: '52px' }}>כמות</th>
                            <th className="py-2 px-3 font-semibold" style={{ color: '#5C4A38', borderBottom: '1px solid #E8DED2', width: '90px', textAlign: 'left', direction: 'ltr' }}>מחיר ליח&apos;</th>
                            <th className="py-2 px-3 font-semibold" style={{ color: '#5C4A38', borderBottom: '1px solid #E8DED2', width: '80px', textAlign: 'left', direction: 'ltr' }}>סה&quot;כ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(invoiceOrder?.מוצרים_בהזמנה ?? []).map(item => (
                            <tr key={item.id} style={{ borderBottom: '1px solid #F0EAE0' }}>
                              <td className="py-2.5 px-3" style={{ color: '#3A2A1A' }}>{buildItemDesc(item)}</td>
                              <td className="py-2.5 px-3 text-center" style={{ color: '#5C4A38' }}>{item.כמות}</td>
                              <td className="py-2.5 px-3" style={{ color: '#5C4A38', textAlign: 'left', direction: 'ltr' }}>{formatCurrency(item.מחיר_ליחידה)}</td>
                              <td className="py-2.5 px-3 font-medium" style={{ color: '#2B1A10', textAlign: 'left', direction: 'ltr' }}>{formatCurrency(item.סהכ)}</td>
                            </tr>
                          ))}
                          {(invoiceOrder?.דמי_משלוח ?? 0) > 0 && (
                            <tr style={{ borderBottom: '1px solid #F0EAE0' }}>
                              <td className="py-2.5 px-3" style={{ color: '#3A2A1A' }}>דמי משלוח</td>
                              <td className="py-2.5 px-3 text-center" style={{ color: '#5C4A38' }}>1</td>
                              <td className="py-2.5 px-3" style={{ color: '#5C4A38', textAlign: 'left', direction: 'ltr' }}>{formatCurrency(invoiceOrder!.דמי_משלוח!)}</td>
                              <td className="py-2.5 px-3 font-medium" style={{ color: '#2B1A10', textAlign: 'left', direction: 'ltr' }}>{formatCurrency(invoiceOrder!.דמי_משלוח!)}</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* totals */}
                    <div className="flex justify-end">
                      <div className="text-sm space-y-1.5" style={{ minWidth: '220px' }}>
                        {(invoiceOrder?.סכום_לפני_הנחה ?? 0) > 0 && (
                          <div className="flex justify-between gap-10">
                            <span style={{ color: '#8A7664' }}>סכום לפני הנחה</span>
                            <span style={{ color: '#3A2A1A' }}>{formatCurrency(invoiceOrder!.סכום_לפני_הנחה!)}</span>
                          </div>
                        )}
                        {(invoiceOrder?.סכום_הנחה ?? 0) > 0 && (
                          <div className="flex justify-between gap-10">
                            <span style={{ color: '#8A7664' }}>
                              הנחה{invoiceOrder?.סוג_הנחה === 'אחוז' && invoiceOrder.ערך_הנחה ? ` ${invoiceOrder.ערך_הנחה}%` : ''}
                            </span>
                            <span style={{ color: '#8A3228' }}>-{formatCurrency(invoiceOrder!.סכום_הנחה!)}</span>
                          </div>
                        )}
                        <div className="flex justify-between gap-10 pt-2 mt-1" style={{ borderTop: '1px solid #E8DED2', fontWeight: 700, fontSize: '15px' }}>
                          <span style={{ color: '#2B1A10' }}>סה&quot;כ לתשלום</span>
                          <span style={{ color: '#8B5E34' }}>{formatCurrency(invoiceView.סכום)}</span>
                        </div>
                      </div>
                    </div>

                    {/* payment method */}
                    {invoiceOrder?.אופן_תשלום && (
                      <div className="mt-5 pt-4 text-xs" style={{ borderTop: '1px solid #F0EAE0', color: '#8A7664' }}>
                        שולם באמצעות: <strong style={{ color: '#5C4A38' }}>{invoiceOrder.אופן_תשלום}</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      );
    })()}
    </>
  );
}
