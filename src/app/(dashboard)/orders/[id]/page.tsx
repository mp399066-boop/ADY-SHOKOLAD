'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { StatusBadge, UrgentBadge } from '@/components/ui/StatusBadge';
import { PageLoading } from '@/components/ui/LoadingSpinner';
import { Combobox } from '@/components/ui/Combobox';
import { OrderDeleteModal, type DeleteChoice } from '@/components/orders/OrderDeleteModal';
import { PartialPaymentForm } from '@/components/orders/PartialPaymentForm';
import { paidTotal } from '@/lib/order-balance';
import { normalizeSearchText, productSearchText } from '@/lib/normalize';
import { getOrderItemContentKey } from '@/lib/order-items-key';
import { sumPetitFours, getCapacityInfo } from '@/lib/packageCapacity';
import { formatDate, formatCurrency } from '@/lib/utils';
import { downloadOrderSummaryPng } from '@/lib/order-summary-png';
import toast from 'react-hot-toast';
import type { Order, OrderItem, Customer, Product, Package, PetitFourType, Employee, WorkTask } from '@/types/database';
import { DeliveryTypeCards } from '@/components/orders/DeliveryTypeCards';
import { useConfirm } from '@/components/ui/ConfirmProvider';
import { CustomerEditModal } from '@/components/customers/CustomerEditModal';
import type { EditForm, EditOrderItem, EditPackageItem, EditCustomItem, FullOrder } from './_components/types';
import { ORDER_STATUSES, PAYMENT_PILL, PAYPLUS_STATIC_LINK, PAYPLUS_API_ENABLED } from './_components/constants';
import { EditRecipientSelect, FieldInput, FieldSelect, Icon, InfoField, StatusTimeline } from './_components/fields';
import { FinancialActionsBar, InvRow, FinancialDocumentsList, InvoicePreviewModal } from './_components/financial';
import { OrderProfitCard } from './_components/OrderProfitCard';

// ─── Main page ────────────────────────────────────────────────────────────────

export default function OrderDetailPage() {
  const confirm = useConfirm();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [order, setOrder] = useState<FullOrder | null>(null);
  // Customer card edited in place from the order.
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  // Manual document issuance — three inline buttons in the financial-documents
  // block. tax_invoice fires straight after a confirm; receipt + invoice_receipt
  // open a small payment-method-only modal first (the doc-type picker modal
  // was removed because the document type is now obvious from which button
  // was pressed). When previewDocType is null the modal stays closed.
  const [previewDocType, setPreviewDocType] = useState<'tax_invoice' | 'receipt' | 'invoice_receipt' | null>(null);
  // Per-doc-type loading: tracks which button shows "מפיק..." and which other
  // buttons are disabled while a request is in flight.
  const [issuingDocType, setIssuingDocType] = useState<'tax_invoice' | 'receipt' | 'invoice_receipt' | null>(null);
  const issuingDoc = issuingDocType !== null;

  // Manual-morning marking modal — opened via "סמן שהופקה ידנית במורנינג"
  const [showManualMorningModal, setShowManualMorningModal] = useState(false);
  const [manualDocType, setManualDocType]     = useState<string>('invoice_receipt');
  const [manualDocNumber, setManualDocNumber] = useState('');
  const [manualDocLink, setManualDocLink]     = useState('');
  const [manualDocNote, setManualDocNote]     = useState('');
  const [savingManualDoc, setSavingManualDoc] = useState(false);

  // Recipients editing — an in-place edit of the people the order ships to.
  // `key` holds the existing row id so the server can update rather than
  // recreate (which would drop the delivery's courier and status).
  type RecipientDraft = {
    key: string;
    שם_נמען: string;
    טלפון_נמען: string;
    כתובת: string;
    עיר: string;
    הוראות_משלוח: string;
    ברכה_טקסט: string;
  };
  const [editingRecipients, setEditingRecipients] = useState(false);
  const [recipientDrafts, setRecipientDrafts] = useState<RecipientDraft[]>([]);
  const [savingRecipients, setSavingRecipients] = useState(false);

  // Order-tasks sidebar section
  const [orderTasks, setOrderTasks]         = useState<WorkTask[]>([]);
  const [taskEmployees, setTaskEmployees]   = useState<Employee[]>([]);
  const [showAddTaskModal, setShowAddTaskModal] = useState(false);
  // Direct PayPlus payment link (PayPlus-direct only — no WooCommerce).
  const [creatingPayplusLink, setCreatingPayplusLink] = useState(false);
  const [payplusLink, setPayplusLink]                 = useState<string | null>(null);
  const [payplusLinkCopied, setPayplusLinkCopied]     = useState(false);
  // Static PayPlus page — copy helpers for manual entry.
  const [copiedOrderNum, setCopiedOrderNum]           = useState(false);
  const [copiedAmount, setCopiedAmount]               = useState(false);
  const [sendingSummaryEmail, setSendingSummaryEmail] = useState(false);
  const [sendingInvoiceEmail, setSendingInvoiceEmail] = useState(false);
  const [downloadingInvoice, setDownloadingInvoice]   = useState(false);
  const [newTaskTitle, setNewTaskTitle]     = useState('');
  const [newTaskEmpId, setNewTaskEmpId]     = useState('');
  const [newTaskDate, setNewTaskDate]       = useState('');
  const [newTaskTime, setNewTaskTime]       = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<'רגיל' | 'דחוף'>('רגיל');
  const [savingOrderTask, setSavingOrderTask] = useState(false);

  // Single source of truth for the manual issuance request. All three buttons
  // (tax_invoice via confirm, receipt + invoice_receipt via the payment-method
  // modal) call this. POSTs to the existing /api/orders/{id}/create-document
  // endpoint — no new API surface. Credit card is one-click: no extra fields
  // collected here (the EF builds the type-3 payment with cardType:0 default).
  const issueDocument = async (
    documentType: 'tax_invoice' | 'receipt' | 'invoice_receipt',
    paymentMethod: string | undefined,
    force: boolean,
    invoiceNotes?: string,
    receiptName?: string,
    clientTaxId?: string,
    generalItem?: string,
    vatExempt?: boolean,
  ): Promise<boolean> => {
    if (!order) return false;
    setIssuingDocType(documentType);
    // Hard log so we can prove what the UI sent if a document later
    // appears with the wrong method. This runs in the browser console;
    // pair it with the [PAYMENT API] / [PAYMENT EF] traces server-side.
    console.log('[PAYMENT UI] documentType:', documentType,
      '| selected paymentMethod:', JSON.stringify(paymentMethod ?? null),
      '| source: manual_modal',
      '| order id:', order.id);
    try {
      const res = await fetch(`/api/orders/${order.id}/create-document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // PAYMENT_DOCS (receipt + invoice_receipt) require the explicit
        // `manual_modal` source. tax_invoice doesn't need it but we send
        // it anyway for shape consistency — the API ignores it on that type.
        body: JSON.stringify({
          documentType, paymentMethod, paymentMethodSource: 'manual_modal', force,
          ...(invoiceNotes?.trim() ? { invoiceNotes: invoiceNotes.trim() } : {}),
          ...(receiptName?.trim() ? { receiptName: receiptName.trim() } : {}),
          // Sent whenever the modal supplied it — INCLUDING the empty string,
          // which means "print no ת.ז / ח.פ". Only a caller that omits the
          // key entirely falls back to the customer card server-side.
          ...(clientTaxId !== undefined ? { clientTaxId: clientTaxId.trim() } : {}),
          // "חשבונית ללא פירוט" — one general line instead of the item list.
          ...(generalItem?.trim() ? { generalItem: generalItem.trim() } : {}),
          // לקוח חו"ל — sent whenever the modal supplied it; `false` = normal VAT.
          ...(typeof vatExempt === 'boolean' ? { vatExempt } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || 'שגיאה בהפקת המסמך');
        return false;
      }
      if (json.skipped) {
        toast('מסמך מסוג זה כבר קיים — לא נוצר חדש', { icon: 'ℹ️' });
        loadOrder();
        return true;
      }
      toast.success(`מסמך הופק — ${json.invoice_number || 'בהצלחה'}`);
      loadOrder();
      return true;
    } catch (err) {
      toast.error('שגיאה ברשת — לא ניתן להפיק מסמך');
      console.error('[create-document] failed:', err);
      return false;
    } finally {
      setIssuingDocType(null);
    }
  };

  // Create a DIRECT PayPlus payment link for this order. POSTs to
  // /api/orders/[id]/create-payment-link, which calls the PayPlus API and
  // saves a payments.payplus.co.il URL to תשלומים.קישור_תשלום. No WooCommerce.
  const handleCreatePayPlusLink = async () => {
    if (!order) return;
    setCreatingPayplusLink(true);
    try {
      const res  = await fetch(`/api/orders/${order.id}/create-payment-link`, { method: 'POST' });
      const json = await res.json().catch(() => ({} as Record<string, unknown>));
      if (!res.ok || !json.ok || typeof json.payment_url !== 'string') {
        toast.error((json as { error?: string }).error || 'שגיאה ביצירת קישור PayPlus');
        return;
      }
      const url = json.payment_url as string;
      // Safety guard: this flow accepts ONLY a direct PayPlus host. Reject any
      // WooCommerce/WordPress (adipatifur.co.il) or other link outright.
      let host = '';
      try { host = new URL(url).host; } catch { /* leave blank */ }
      if (host !== 'payments.payplus.co.il') {
        console.error('[create-payment-link UI] rejected non-PayPlus host:', host, '| url:', url);
        toast.error(`קישור לא תקין — מצופה payments.payplus.co.il אך התקבל ${host || 'לא ידוע'}`);
        return;
      }
      setPayplusLink(url);
      setPayplusLinkCopied(false);
      toast.success('נוצר קישור PayPlus');
      loadOrder();
    } catch (err) {
      console.error('[create-payment-link UI] failed:', err);
      toast.error('שגיאה ברשת — לא ניתן ליצור קישור PayPlus');
    } finally {
      setCreatingPayplusLink(false);
    }
  };

  const handleMarkManualMorning = async () => {
    if (!order) return;
    setSavingManualDoc(true);
    try {
      const docTypeMap: Record<string, string> = {
        'invoice_receipt': 'invoice_receipt',
        'tax_invoice':     'tax_invoice',
        'receipt':         'receipt',
      };
      const res = await fetch('/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          הזמנה_id:        order.id,
          לקוח_id:         order.לקוח_id,
          מספר_חשבונית:    manualDocNumber.trim() || '',
          קישור_חשבונית:   manualDocLink.trim() || null,
          סכום:            0,
          סוג_מסמך:        docTypeMap[manualDocType] ?? manualDocType,
          מקור:            'manual_morning',
          סטטוס:           'issued_manually',
          הערה:            manualDocNote.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || 'שגיאה בשמירה'); return; }
      toast.success('סומן בהצלחה — הופקה ידנית במורנינג');
      setShowManualMorningModal(false);
      setManualDocNumber('');
      setManualDocLink('');
      setManualDocNote('');
      setManualDocType('invoice_receipt');
      loadOrder();
    } finally {
      setSavingManualDoc(false);
    }
  };

  // UI-only: tracks which package rows are expanded to show their petit-fours
  const [expandedPackages, setExpandedPackages] = useState<Set<string>>(new Set());
  const togglePackage = (lineId: string) =>
    setExpandedPackages(prev => {
      const next = new Set(prev);
      if (next.has(lineId)) next.delete(lineId); else next.add(lineId);
      return next;
    });
  const [showEditItems, setShowEditItems] = useState(false);

  // Catalogue data for dropdowns in the edit modal
  const [products, setProducts] = useState<Product[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [petitFourTypes, setPetitFourTypes] = useState<PetitFourType[]>([]);

  // Edit form state — order header fields
  const [editForm, setEditForm] = useState<EditForm>({
    הזמנה_דחופה: false,
    סוג_אספקה: 'איסוף עצמי',
    תאריך_אספקה: '',
    שעת_אספקה: '',
    delivery_time_flexible: false,
    מקור_ההזמנה: '',
    שם_מקבל: '',
    טלפון_מקבל: '',
    כתובת_מקבל_ההזמנה: '',
    עיר: '',
    הוראות_משלוח: '',
    דמי_משלוח: '',
    ברכה_טקסט: '',
    הערות_להזמנה: '',
    אופן_תשלום: '',
    סטטוס_תשלום: 'ממתין',
    סטטוס_הזמנה: 'חדשה',
    סוג_הנחה: 'ללא',
    ערך_הנחה: '0',
    סוג_הזמנה: 'רגיל',
  });

  // Edit state — order items
  const [editItems, setEditItems] = useState<EditOrderItem[]>([]);
  const [editPackages, setEditPackages] = useState<EditPackageItem[]>([]);
  const [editCustomItems, setEditCustomItems] = useState<EditCustomItem[]>([]);
  // Recipient type state for edit modal (UI-only until migration 015 is applied)
  const [editRecipientType, setEditRecipientType] = useState<'customer' | 'other'>('customer');

  // ── Courier picker — small inline UI in the delivery card ──────────────────
  // Couriers come from the existing שליחים table via the existing
  // GET /api/couriers endpoint. Assignment writes only משלוחים.courier_id
  // via POST /api/orders/[id]/courier — no other delivery fields touched.
  type CourierOption = { id: string; שם_שליח: string; טלפון_שליח: string | null };
  const [courierOptions, setCourierOptions] = useState<CourierOption[]>([]);
  const [savingCourier, setSavingCourier]   = useState(false);
  // Inline "new courier" form — lets the picker create a שליחים row without
  // leaving the order. Creation goes through the existing POST /api/couriers.
  const [showNewCourier, setShowNewCourier] = useState(false);
  const [creatingCourier, setCreatingCourier] = useState(false);
  const [newCourier, setNewCourier] = useState({ שם_שליח: '', טלפון_שליח: '', אימייל_שליח: '' });

  useEffect(() => {
    fetch('/api/couriers')
      .then(r => r.json())
      .then(({ data }) => {
        if (Array.isArray(data)) {
          setCourierOptions(data.map((c: Record<string, unknown>) => ({
            id:          String(c.id ?? ''),
            שם_שליח:    String(c.שם_שליח ?? ''),
            טלפון_שליח: (c.טלפון_שליח as string | null) ?? null,
          })));
        }
      })
      .catch(() => { /* picker just stays empty — non-fatal */ });
  }, []);

  const assignCourier = async (courierId: string | null) => {
    if (!order) return;
    setSavingCourier(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/courier`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courier_id: courierId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'שגיאה בשמירת שליח');
      toast.success(courierId ? 'שליח שובץ' : 'שיוך שליח בוטל');
      reloadOrder();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשמירת שליח');
    } finally {
      setSavingCourier(false);
    }
  };

  // ── Multi-recipient courier tools ──────────────────────────────────────────
  // One courier for every address (deliveryId omitted) or a courier per
  // recipient (deliveryId = that recipient's stop).
  const [stopCourierBusy, setStopCourierBusy] = useState<string | null>(null);
  const [allStopsCourier, setAllStopsCourier] = useState('');
  // Shown when the browser blocked the WhatsApp tab — a link to click instead.
  const [blockedWaUrl, setBlockedWaUrl] = useState<string | null>(null);

  const assignStopCourier = async (courierId: string | null, deliveryId?: string) => {
    if (!order) return;
    setStopCourierBusy(deliveryId ?? 'all');
    try {
      const res = await fetch(`/api/orders/${order.id}/courier`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courier_id: courierId, ...(deliveryId ? { delivery_id: deliveryId } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'שגיאה בשמירת שליח');
      toast.success(!courierId ? 'שיוך שליח בוטל' : deliveryId ? 'שליח שובץ לנמען' : 'השליח שובץ לכל הכתובות');
      if (!deliveryId) setAllStopsCourier('');
      reloadOrder();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשמירת שליח');
    } finally {
      setStopCourierBusy(null);
    }
  };

  // Asks the server for the WhatsApp link (all of a courier's addresses, or
  // one stop) and opens it. The tab is opened before the request so the
  // browser treats it as part of the click and doesn't block it.
  const sendStopsToCourier = async (target: { courier_id: string } | { delivery_id: string }) => {
    if (!order) return;
    const key = 'courier_id' in target ? `wa-${target.courier_id}` : `wa-${target.delivery_id}`;
    const win = window.open('', '_blank');
    setStopCourierBusy(key);
    try {
      const res = await fetch(`/api/orders/${order.id}/courier-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.whatsapp_url) throw new Error(json.error || 'שגיאה בהכנת ההודעה לשליח');
      if (win && !win.closed) {
        win.location.href = json.whatsapp_url;
        setBlockedWaUrl(null);
      } else {
        setBlockedWaUrl(json.whatsapp_url);
      }
    } catch (err: unknown) {
      if (win && !win.closed) win.close();
      toast.error(err instanceof Error ? err.message : 'שגיאה בהכנת ההודעה לשליח');
    } finally {
      setStopCourierBusy(null);
    }
  };

  // Creates a new שליח from the order screen and immediately assigns it to
  // this order's משלוחים row. Validation mirrors POST /api/couriers (name is
  // required, plus at least one of phone/email) so the user gets the error
  // before the round-trip; the server re-validates anyway.
  const createCourierAndAssign = async () => {
    const name  = newCourier.שם_שליח.trim();
    const phone = newCourier.טלפון_שליח.trim();
    const email = newCourier.אימייל_שליח.trim();
    if (!name) { toast.error('יש להזין שם שליח'); return; }
    if (!phone && !email) { toast.error('יש להזין טלפון או אימייל לשליח'); return; }

    setCreatingCourier(true);
    try {
      const res = await fetch('/api/couriers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ שם_שליח: name, טלפון_שליח: phone, אימייל_שליח: email }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'שגיאה ביצירת שליח');

      const created = json.data as Record<string, unknown> | undefined;
      const createdId = String(created?.id ?? '');
      if (!createdId) throw new Error('שגיאה ביצירת שליח');

      setCourierOptions(prev => [
        ...prev,
        { id: createdId, שם_שליח: name, טלפון_שליח: phone || null },
      ].sort((a, b) => a.שם_שליח.localeCompare(b.שם_שליח, 'he')));
      setNewCourier({ שם_שליח: '', טלפון_שליח: '', אימייל_שליח: '' });
      setShowNewCourier(false);
      toast.success('שליח נוסף');
      await assignCourier(createdId);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה ביצירת שליח');
    } finally {
      setCreatingCourier(false);
    }
  };

  // Builds the wa.me URL for the assigned courier. Returns null when there
  // is no courier or the courier has no phone — caller renders a small
  // notice in that case.
  const buildCourierWhatsappUrl = (): string | null => {
    if (!order) return null;
    const courier = order.משלוח?.שליחים;
    const phone = courier?.טלפון_שליח?.replace(/\D/g, '') ?? '';
    if (!phone) return null;
    // wa.me wants international format; default Israeli mobile (0...) to 972.
    const intl = phone.startsWith('0') ? `972${phone.slice(1)}` : phone;
    const recipient   = order.שם_מקבל || `${order.לקוחות?.שם_פרטי ?? ''} ${order.לקוחות?.שם_משפחה ?? ''}`.trim();
    const recipPhone  = order.טלפון_מקבל || order.לקוחות?.טלפון || '';
    const address     = [order.כתובת_מקבל_ההזמנה, order.עיר].filter(Boolean).join(', ');
    const when        = [order.תאריך_אספקה, order.שעת_אספקה].filter(Boolean).join(' ');
    const instr       = order.הוראות_משלוח || '';
    const trackingUrl = order.משלוח && (order.משלוח as Record<string, unknown>)['delivery_token']
      ? `${typeof window !== 'undefined' ? window.location.origin : ''}/d/${(order.משלוח as Record<string, unknown>)['delivery_token']}`
      : '';
    const lines = [
      `שלום! משלוח חדש להזמנה ${order.מספר_הזמנה}`,
      recipient   ? `מקבל: ${recipient}`              : '',
      recipPhone  ? `טלפון: ${recipPhone}`            : '',
      address     ? `כתובת: ${address}`               : '',
      when        ? `מועד אספקה: ${when}`             : '',
      instr       ? `הוראות: ${instr}`                : '',
      trackingUrl ? `קישור עדכון משלוח: ${trackingUrl}` : '',
    ].filter(Boolean).join('\n');
    return `https://wa.me/${intl}?text=${encodeURIComponent(lines)}`;
  };

  // ── Load order ──────────────────────────────────────────────────────────────

  const loadOrder = () => {
    setLoading(true);
    fetch(`/api/orders/${id}`)
      .then(r => r.json())
      .then(({ data }) => setOrder(data))
      .finally(() => setLoading(false));
  };

  // Silent refresh — updates order state without triggering the full-page loading spinner.
  const reloadOrder = () => {
    fetch(`/api/orders/${id}`)
      .then(r => r.json())
      .then(({ data }) => { if (data) setOrder(data); });
  };

  // ── Recipients ──────────────────────────────────────────────────────────

  const openEditRecipients = () => {
    setRecipientDrafts((order?.נמענים ?? []).map(r => ({
      key: r.id,
      שם_נמען: r.שם_נמען || '',
      טלפון_נמען: r.טלפון_נמען || '',
      כתובת: r.כתובת || '',
      עיר: r.עיר || '',
      הוראות_משלוח: r.הוראות_משלוח || '',
      ברכה_טקסט: r.ברכה_טקסט || '',
    })));
    setEditingRecipients(true);
  };

  const updateRecipientDraft = (idx: number, field: keyof RecipientDraft, value: string) =>
    setRecipientDrafts(prev => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)));

  const addRecipientDraft = () =>
    setRecipientDrafts(prev => [...prev, {
      // A blank key marks a brand-new recipient — the server inserts it.
      key: '', שם_נמען: '', טלפון_נמען: '', כתובת: '', עיר: '', הוראות_משלוח: '', ברכה_טקסט: '',
    }]);

  const removeRecipientDraft = (idx: number) =>
    setRecipientDrafts(prev => prev.filter((_, i) => i !== idx));

  const saveRecipients = async () => {
    const blankIdx = recipientDrafts.findIndex(r => !r.שם_נמען.trim());
    if (blankIdx >= 0) {
      toast.error(`יש להזין שם לנמען ${blankIdx + 1} (או למחוק אותו)`);
      return;
    }
    setSavingRecipients(true);
    try {
      const res = await fetch(`/api/orders/${id}/recipients`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ נמענים: recipientDrafts }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שמירת הנמענים נכשלה');
      toast.success('הנמענים עודכנו');
      setEditingRecipients(false);
      reloadOrder();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שמירת הנמענים נכשלה');
    } finally {
      setSavingRecipients(false);
    }
  };

  const sendSummaryEmail = async () => {
    setSendingSummaryEmail(true);
    try {
      const res = await fetch(`/api/orders/${id}/send-email`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שגיאה');
      toast.success(json.message || 'סיכום נשלח ללקוח');
      reloadOrder();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשליחה');
    } finally {
      setSendingSummaryEmail(false);
    }
  };

  // Manually email an already-issued invoice to the customer. Used when the
  // customer had no email at the time the document was created (so it was never
  // delivered). Does NOT generate a new document — the server resends the
  // existing Morning document link.
  const sendInvoiceToCustomer = async () => {
    // Instant, exact-worded feedback when no email is on file — skip the request.
    if (!order?.לקוחות?.אימייל?.trim()) {
      toast.error('לא קיים מייל ללקוחה. יש לעדכן מייל בכרטיס הלקוחה ואז לשלוח שוב.');
      return;
    }
    setSendingInvoiceEmail(true);
    try {
      const res = await fetch(`/api/orders/${id}/send-invoice`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שגיאה בשליחת החשבונית');
      toast.success(json.message || 'החשבונית נשלחה ללקוחה');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשליחת החשבונית');
    } finally {
      setSendingInvoiceEmail(false);
    }
  };

  // Send the customer the issued invoice on WhatsApp. The server builds the
  // wa.me link; its message holds a signed PDF link (Morning's own viewer link
  // makes the customer log in). The tab opens before the await so mobile
  // browsers don't block it as a popup.
  const sendInvoiceWhatsapp = async () => {
    const tab = window.open('', '_blank');
    try {
      const res = await fetch(`/api/orders/${id}/invoice-whatsapp`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok || !json.url) throw new Error(json.error || 'שגיאה ביצירת הקישור');
      if (tab) tab.location.href = json.url;
      else window.location.href = json.url;
    } catch (err: unknown) {
      tab?.close();
      toast.error(err instanceof Error ? err.message : 'שגיאה ביצירת הקישור');
    }
  };

  // Download the issued invoice PDF (the same document the "send" action uses).
  // Streams the PDF from the server and triggers a browser download; does NOT
  // generate a new document.
  const downloadInvoice = () => {
    // Direct browser navigation to the streaming endpoint — the server returns
    // the PDF as an attachment, so the browser handles the download itself.
    // (No fetch/blob: that path failed behind content-filtering proxies.)
    window.location.href = `/api/orders/${id}/invoice.pdf`;
  };

  // ── Download order summary as a WhatsApp-ready PNG ─────────────────────────
  // Generated entirely in the browser (no Supabase write, no new dependency).
  // Uses only data already shown on this page; empty fields are skipped.
  const [downloadingSummary, setDownloadingSummary] = useState(false);

  const handleDownloadSummary = async () => {
    if (!order) return;
    setDownloadingSummary(true);
    try {
      // Fetch the exact email-summary HTML (same template the customer email
      // uses) and rasterise it to a PNG in the browser — so the WhatsApp image
      // looks identical to the email.
      const res = await fetch(`/api/orders/${order.id}/summary-image`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.html) {
        throw new Error(json.error || 'שגיאה בהכנת הסיכום');
      }
      await downloadOrderSummaryPng({
        html: json.html as string,
        orderNumber: (json.orderNumber as string) || order.מספר_הזמנה,
      });
      toast.success('סיכום ההזמנה הורד');
    } catch (err) {
      console.error('[order-summary-png] failed:', err);
      toast.error(err instanceof Error ? err.message : 'שגיאה ביצירת סיכום ההזמנה');
    } finally {
      setDownloadingSummary(false);
    }
  };

  // ── Delete order ─────────────────────────────────────────────────────────
  // Safe delete from the detail page. Reuses the existing DELETE
  // /api/orders/[id] endpoint, which enforces the invoice guard server-side
  // (a 409 with a Hebrew message when a document was already issued). The
  // confirm modal shows the order number; on success we redirect to /orders.
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const handleDeleteOrder = async (choice: DeleteChoice) => {
    if (!order) return;
    setDeleting(true);
    try {
      const qs = new URLSearchParams();
      if (choice.restoreCompleted) qs.set('restoreCompleted', '1');
      if (choice.invoiceCancelled) qs.set('invoiceCancelled', '1');
      const res = await fetch(`/api/orders/${order.id}?${qs}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || 'שגיאה במחיקת ההזמנה');
        return;
      }
      toast.success('ההזמנה נמחקה');
      setShowDeleteConfirm(false);
      router.push('/orders');
    } catch {
      toast.error('שגיאה ברשת — לא ניתן למחוק את ההזמנה');
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => { loadOrder(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Safe debug: confirm exactly which static PayPlus link is baked into THIS
  // build (NEXT_PUBLIC_ vars are inlined at build time). Logs host + last 6 of
  // the UID only — no secret. After a redeploy, check this to verify the live
  // link matches the current Vercel env value.
  useEffect(() => {
    if (!PAYPLUS_STATIC_LINK) { console.log('[PayPlus static] env NEXT_PUBLIC_PAYPLUS_STATIC_PAYMENT_LINK is NOT set'); return; }
    try {
      const u   = new URL(PAYPLUS_STATIC_LINK);
      const seg = u.pathname.replace(/\/+$/, '').split('/').pop() || '';
      console.log('[PayPlus static] host:', u.host, '| link suffix:', seg.slice(-6), '| api_button_enabled:', PAYPLUS_API_ENABLED);
    } catch { console.log('[PayPlus static] env value is not a valid URL'); }
  }, []);

  // ── Load tasks + employees for this order (once per order id) ──────────────

  useEffect(() => {
    if (!id) return;
    Promise.all([
      fetch(`/api/tasks?order_id=${id}`).then(r => r.json()),
      fetch('/api/employees').then(r => r.json()),
    ]).then(([tj, ej]) => {
      setOrderTasks(tj.data || []);
      setTaskEmployees((ej.data || []).filter((e: Employee) => e.פעיל));
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAddOrderTask = async () => {
    if (!newTaskTitle.trim() || !order) return;
    setSavingOrderTask(true);
    try {
      const res  = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          שם_משימה:  newTaskTitle.trim(),
          הזמנה_id:  order.id,
          עובד_id:   newTaskEmpId  || null,
          תאריך_יעד: newTaskDate   || null,
          שעת_יעד:   newTaskTime   || null,
          עדיפות:    newTaskPriority,
        }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || 'שגיאה'); return; }
      setOrderTasks(prev => [json.data, ...prev]);
      setShowAddTaskModal(false);
      setNewTaskTitle(''); setNewTaskEmpId(''); setNewTaskDate(''); setNewTaskTime(''); setNewTaskPriority('רגיל');
      toast.success('משימה נוספה');
    } finally {
      setSavingOrderTask(false);
    }
  };

  const handleOrderTaskStatusChange = async (taskId: string, status: WorkTask['סטטוס']) => {
    const res  = await fetch(`/api/tasks/${taskId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ סטטוס: status }) });
    const json = await res.json();
    if (!res.ok) { toast.error(json.error || 'שגיאה'); return; }
    setOrderTasks(prev => prev.map(t => t.id === taskId ? { ...t, סטטוס: status } : t));
  };

  // ── Load catalogue (once) ───────────────────────────────────────────────────

  useEffect(() => {
    Promise.all([
      fetch('/api/products?active=true').then(r => r.json()),
      fetch('/api/packages').then(r => r.json()),
      fetch('/api/petit-four-types').then(r => r.json()),
    ]).then(([p, pkg, pf]) => {
      const allProducts: Product[] = p.data || [];
      console.log('[order-edit] products loaded:', allProducts.length,
        '| business-only count:', allProducts.filter((x: Product) => x.לקוחות_עסקיים_בלבד).length);
      setProducts(allProducts);
      setPackages(pkg.data || []);
      setPetitFourTypes(pf.data || []);
    });
  }, []);

  // ── Status updates ──────────────────────────────────────────────────────────

  const updateStatus = async (status: string) => {
    setUpdatingStatus(true);
    try {
      const res = await fetch(`/api/orders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ סטטוס_הזמנה: status }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setOrder(prev => prev ? { ...prev, סטטוס_הזמנה: json.data.סטטוס_הזמנה } : prev);
      toast.success('סטטוס עודכן');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בעדכון');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const updatePaymentStatus = async (status: string) => {
    const res = await fetch(`/api/orders/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ סטטוס_תשלום: status }),
    });
    if (res.ok) {
      setOrder(prev => prev ? { ...prev, סטטוס_תשלום: status as Order['סטטוס_תשלום'] } : prev);
      toast.success('סטטוס תשלום עודכן');
    }
  };

  // ── Partial payments ("שולם X עד עכשיו") ─────────────────────────────────
  const [showPartialForm, setShowPartialForm] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);

  const recordPartialPayment = async (amount: number, method: string) => {
    setSavingPayment(true);
    try {
      const res = await fetch(`/api/orders/${id}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ סכום: amount, אמצעי_תשלום: method }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error || 'רישום התשלום נכשל'); return; }
      toast.success(json.fullyPaid ? 'התשלום נרשם — אין יתרה. אפשר לסמן "שולם".' : 'התשלום נרשם');
      setShowPartialForm(false);
      loadOrder();
    } catch { toast.error('שגיאה ברשת'); }
    finally { setSavingPayment(false); }
  };

  const removePayment = async (paymentId: string) => {
    if (!(await confirm('למחוק את התשלום הזה?'))) return;
    const res = await fetch(`/api/orders/${id}/payments?paymentId=${paymentId}`, { method: 'DELETE' });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(json.error || 'מחיקת התשלום נכשלה'); return; }
    toast.success('התשלום נמחק');
    loadOrder();
  };

  // ── Open edit modal ──────────────────────────────────────────────────────────

  const openEdit = () => {
    if (!order) return;

    // Derive recipient type heuristically from stored fields vs customer data
    const custFullName = `${order.לקוחות?.שם_פרטי || ''} ${order.לקוחות?.שם_משפחה || ''}`.trim();
    const nameMatches = order.שם_מקבל === custFullName;
    const phoneMatches = !order.טלפון_מקבל || order.טלפון_מקבל === order.לקוחות?.טלפון;
    setEditRecipientType(nameMatches && phoneMatches ? 'customer' : 'other');

    setEditForm({
      הזמנה_דחופה: order.הזמנה_דחופה ?? false,
      סוג_אספקה: order.סוג_אספקה ?? 'איסוף עצמי',
      תאריך_אספקה: order.תאריך_אספקה ?? '',
      שעת_אספקה: order.שעת_אספקה ?? '',
      delivery_time_flexible: order.delivery_time_flexible ?? false,
      מקור_ההזמנה: order.מקור_ההזמנה ?? '',
      שם_מקבל: order.שם_מקבל ?? '',
      טלפון_מקבל: order.טלפון_מקבל ?? '',
      כתובת_מקבל_ההזמנה: order.כתובת_מקבל_ההזמנה ?? '',
      עיר: order.עיר ?? '',
      הוראות_משלוח: order.הוראות_משלוח ?? '',
      דמי_משלוח: order.דמי_משלוח != null ? String(order.דמי_משלוח) : '',
      ברכה_טקסט: order.ברכה_טקסט ?? '',
      הערות_להזמנה: order.הערות_להזמנה ?? '',
      אופן_תשלום: order.אופן_תשלום ?? '',
      סטטוס_תשלום: order.סטטוס_תשלום,
      סטטוס_הזמנה: order.סטטוס_הזמנה,
      סוג_הנחה: (order.סוג_הנחה as 'ללא' | 'אחוז' | 'סכום') ?? 'ללא',
      ערך_הנחה: order.ערך_הנחה != null ? String(order.ערך_הנחה) : '0',
      סוג_הזמנה: (order.סוג_הזמנה as 'רגיל' | 'סאטמר') ?? 'רגיל',
    });

    setShowEdit(true);
  };

  // ── Open items-edit modal ────────────────────────────────────────────────────

  const openEditItems = () => {
    if (!order) return;

    const productRows = (order.מוצרים_בהזמנה || [])
      .filter(item => item.סוג_שורה === 'מוצר')
      .map(item => ({
        מוצר_id: item.מוצר_id || '',
        שם_מוצר: item.מוצרים_למכירה?.שם_מוצר || '',
        כמות: item.כמות,
        מחיר_ליחידה: item.מחיר_ליחידה,
        סהכ: item.סהכ,
        הערות_לשורה: item.הערות_לשורה || '',
        נמען_id: item.נמען_id || '',
      }));
    setEditItems(productRows);

    const packageRows = (order.מוצרים_בהזמנה || [])
      .filter(item => item.סוג_שורה === 'מארז')
      .map(item => {
        const matched = packages.find(
          p => p.גודל_מארז === item.גודל_מארז && p.מחיר_מארז === item.מחיר_ליחידה,
        );
        return {
          _packageId: matched?.id || '',
          שם_מארז: matched?.שם_מארז || `מארז ${item.גודל_מארז || ''} יח׳`,
          גודל_מארז: item.גודל_מארז || 0,
          כמות: item.כמות,
          מחיר_ליחידה: item.מחיר_ליחידה,
          סהכ: item.סהכ,
          הערות_לשורה: item.הערות_לשורה || '',
          נמען_id: item.נמען_id || '',
          פטיפורים: (item.בחירת_פטיפורים_בהזמנה || []).map(sel => ({
            פטיפור_id: sel.פטיפור_id,
            שם: sel.סוגי_פטיפורים?.שם_פטיפור || '',
            כמות: sel.כמות,
          })),
        };
      });
    setEditPackages(packageRows);

    const customRows = (order.מוצרים_בהזמנה || [])
      .filter(item => item.סוג_שורה === 'מוצר_ידני' || item.סוג_שורה === 'תוספת_תשלום')
      .map(item => {
        // Negative-price תוספת_תשלום rows were saved as discount items — show them as 'הנחה_תשלום' in the editor.
        const isDiscount = item.סוג_שורה === 'תוספת_תשלום' && (item.מחיר_ליחידה ?? 0) < 0;
        return {
          שם_פריט_מותאם: item.שם_פריט_מותאם || '',
          סוג_שורה: (isDiscount ? 'הנחה_תשלום' : item.סוג_שורה) as 'מוצר_ידני' | 'תוספת_תשלום' | 'הנחה_תשלום',
          כמות: item.כמות,
          מחיר_ליחידה: Math.abs(item.מחיר_ליחידה),  // UI always shows positive
          סהכ: item.סהכ,
          הערות_לשורה: item.הערות_לשורה || '',
          נמען_id: item.נמען_id || '',
        };
      });
    setEditCustomItems(customRows);

    setShowEditItems(true);
  };

  // ── Save edit ────────────────────────────────────────────────────────────────

  const saveEdit = async () => {
    setSaving(true);
    try {
      // 1. Save order header fields
      const payload: Record<string, unknown> = {
        הזמנה_דחופה: editForm.הזמנה_דחופה,
        סוג_הזמנה: editForm.סוג_הזמנה,
        סוג_אספקה: editForm.סוג_אספקה,
        תאריך_אספקה: editForm.תאריך_אספקה || null,
        שעת_אספקה: editForm.שעת_אספקה || null,
        delivery_time_flexible: editForm.delivery_time_flexible,
        מקור_ההזמנה: editForm.מקור_ההזמנה || null,
        ברכה_טקסט: editForm.ברכה_טקסט || null,
        הערות_להזמנה: editForm.הערות_להזמנה || null,
        אופן_תשלום: editForm.אופן_תשלום || null,
        סטטוס_תשלום: editForm.סטטוס_תשלום,
        סטטוס_הזמנה: editForm.סטטוס_הזמנה,
      };
      if (editForm.סוג_אספקה === 'משלוח') {
        payload.שם_מקבל = editForm.שם_מקבל || null;
        payload.טלפון_מקבל = editForm.טלפון_מקבל || null;
        payload.כתובת_מקבל_ההזמנה = editForm.כתובת_מקבל_ההזמנה || null;
        payload.עיר = editForm.עיר || null;
        payload.הוראות_משלוח = editForm.הוראות_משלוח || null;
        payload.דמי_משלוח = editForm.דמי_משלוח !== '' ? Number(editForm.דמי_משלוח) : null;
        payload.delivery_recipient_type = editRecipientType;
      } else {
        payload.שם_מקבל = null;
        payload.טלפון_מקבל = null;
        payload.כתובת_מקבל_ההזמנה = null;
        payload.עיר = null;
        payload.הוראות_משלוח = null;
        payload.דמי_משלוח = null;
        payload.delivery_recipient_type = null;
      }

      console.log('[saveEdit] PATCH payload:', payload);
      const patchRes = await fetch(`/api/orders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const patchJson = await patchRes.json();
      if (!patchRes.ok) throw new Error(patchJson.error || `PATCH failed ${patchRes.status}`);

      setShowEdit(false);
      toast.success('פרטי הזמנה עודכנו בהצלחה');
      loadOrder();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'שגיאה בשמירה';
      console.error('[saveEdit] error:', msg, err);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // ── Save items only ──────────────────────────────────────────────────────────

  const saveItems = async () => {
    // Block when any package's petit-four selection exceeds the package size.
    // Packages with size 0 are skipped — those show only a soft warning.
    for (let i = 0; i < editPackages.length; i++) {
      const pkg = editPackages[i];
      const info = getCapacityInfo(sumPetitFours(pkg.פטיפורים), pkg.גודל_מארז);
      if (info.blocking) {
        toast.error(`מארז ${i + 1} (${pkg.שם_מארז || 'ללא שם'}): ${info.message} — יש להפחית ${info.overage} יחידות`);
        return;
      }
    }
    // Block save when any selected product line has no price. The price field
    // is editable here, so a 0/empty value is almost always an unfilled manual
    // entry — not an intentional zero. Same intent as the new-order guard for
    // products with no price-list entry.
    const noPriceItem = editItems.find(i => i.מוצר_id && (!i.מחיר_ליחידה || i.מחיר_ליחידה <= 0));
    if (noPriceItem) {
      toast(`מחיר ריק למוצר "${noPriceItem.שם_מוצר || ''}" — שמור בכל זאת`, { icon: 'ℹ️' });
    }
    setSaving(true);
    try {
      const itemsPayload = {
        מוצרים: editItems
          .filter(i => i.מוצר_id)
          .map(i => ({
            מוצר_id: i.מוצר_id,
            כמות: i.כמות,
            מחיר_ליחידה: i.מחיר_ליחידה,
            הערות_לשורה: i.הערות_לשורה || null,
            נמען_id: i.נמען_id || null,
          })),
        מארזים: editPackages.map(p => ({
          גודל_מארז: p.גודל_מארז,
          כמות: p.כמות,
          מחיר_ליחידה: p.מחיר_ליחידה,
          הערות_לשורה: p.הערות_לשורה || null,
          נמען_id: p.נמען_id || null,
          פטיפורים: p.פטיפורים.map(pf => ({ פטיפור_id: pf.פטיפור_id, כמות: pf.כמות })),
        })),
        פריטים_ידניים: editCustomItems
          .filter(i => i.שם_פריט_מותאם.trim() || i.סוג_שורה === 'הנחה_תשלום')
          .map(i => ({
            שם_פריט_מותאם: i.שם_פריט_מותאם.trim() || 'הנחה',
            // הנחה_תשלום is UI-only; save as תוספת_תשלום with a negative price.
            סוג_שורה: i.סוג_שורה === 'הנחה_תשלום' ? 'תוספת_תשלום' : i.סוג_שורה,
            כמות: i.כמות,
            מחיר_ליחידה: i.סוג_שורה === 'הנחה_תשלום' ? -Math.abs(i.מחיר_ליחידה) : i.מחיר_ליחידה,
            הערות_לשורה: i.הערות_לשורה || null,
            נמען_id: i.נמען_id || null,
          })),
        סוג_הנחה: (order?.סוג_הנחה as 'ללא' | 'אחוז' | 'סכום') ?? 'ללא',
        ערך_הנחה: order?.ערך_הנחה ?? 0,
        דמי_משלוח: order?.דמי_משלוח ?? 0,
      };

      console.log('[saveItems] payload:', JSON.stringify(itemsPayload, null, 2));

      const res = await fetch(`/api/orders/${id}/items`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(itemsPayload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `שגיאה ${res.status}`);

      setShowEditItems(false);
      toast.success('מוצרי ההזמנה עודכנו בהצלחה');
      if (json.data) setOrder(prev => prev ? { ...prev, ...json.data } : prev);
      reloadOrder();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'שגיאה בשמירה';
      console.error('[saveItems] error:', msg, err);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // ── Edit items helpers ───────────────────────────────────────────────────────

  const addProductItem = () => {
    setEditItems(prev => [
      ...prev,
      { מוצר_id: '', שם_מוצר: '', כמות: 1, מחיר_ליחידה: 0, סהכ: 0, הערות_לשורה: '' },
    ]);
  };

  const updateProductItem = (idx: number, field: string, value: string | number) => {
    setEditItems(prev => {
      const items = [...prev];
      const item = { ...items[idx], [field]: value };
      if (field === 'מוצר_id') {
        const prod = products.find(p => p.id === value);
        if (prod) { item.שם_מוצר = prod.שם_מוצר; item.מחיר_ליחידה = prod.מחיר; }
      }
      item.סהכ = item.כמות * item.מחיר_ליחידה;
      items[idx] = item;
      return items;
    });
  };

  const removeProductItem = (idx: number) => setEditItems(prev => prev.filter((_, i) => i !== idx));

  const addPackageItem = () => {
    setEditPackages(prev => [
      ...prev,
      { _packageId: '', שם_מארז: '', גודל_מארז: 0, כמות: 1, מחיר_ליחידה: 0, סהכ: 0, הערות_לשורה: '', פטיפורים: [] },
    ]);
  };

  const updatePackageItem = (idx: number, field: string, value: string | number) => {
    setEditPackages(prev => {
      const items = [...prev];
      let item = { ...items[idx], [field]: value };
      if (field === '_packageId') {
        const pkg = packages.find(p => p.id === value);
        if (pkg) {
          item.שם_מארז = pkg.שם_מארז;
          item.גודל_מארז = pkg.גודל_מארז;
          item.מחיר_ליחידה = pkg.מחיר_מארז;
        }
      }
      item.סהכ = item.כמות * item.מחיר_ליחידה;
      items[idx] = item;
      return items;
    });
  };

  const removePackageItem = (idx: number) => setEditPackages(prev => prev.filter((_, i) => i !== idx));

  const addPetitFour = (pkgIdx: number, pfId: string) => {
    const pf = petitFourTypes.find(p => p.id === pfId);
    if (!pf) return;
    setEditPackages(prev => {
      const items = [...prev];
      const pkg = { ...items[pkgIdx] };
      if (!pkg.פטיפורים.find(p => p.פטיפור_id === pfId)) {
        pkg.פטיפורים = [...pkg.פטיפורים, { פטיפור_id: pfId, שם: pf.שם_פטיפור, כמות: 1 }];
      }
      items[pkgIdx] = pkg;
      return items;
    });
  };

  const updatePetitFourQty = (pkgIdx: number, pfIdx: number, qty: number) => {
    setEditPackages(prev => {
      const items = [...prev];
      const pkg = { ...items[pkgIdx] };
      const safeQty = Math.max(1, Math.floor(Number(qty) || 1));
      const cap = Number(pkg.גודל_מארז) || 0;
      let nextQty = safeQty;
      if (cap > 0) {
        const others = pkg.פטיפורים.reduce((sum, pf, i) => i === pfIdx ? sum : sum + (Number(pf.כמות) || 0), 0);
        const max = Math.max(1, cap - others);
        if (safeQty > max) nextQty = max;
      }
      pkg.פטיפורים = pkg.פטיפורים.map((pf, i) => i === pfIdx ? { ...pf, כמות: nextQty } : pf);
      items[pkgIdx] = pkg;
      return items;
    });
  };

  const removePetitFour = (pkgIdx: number, pfIdx: number) => {
    setEditPackages(prev => {
      const items = [...prev];
      const pkg = { ...items[pkgIdx] };
      pkg.פטיפורים = pkg.פטיפורים.filter((_, i) => i !== pfIdx);
      items[pkgIdx] = pkg;
      return items;
    });
  };

  const addCustomItem = () => {
    setEditCustomItems(prev => [...prev, { שם_פריט_מותאם: '', סוג_שורה: 'תוספת_תשלום', כמות: 1, מחיר_ליחידה: 0, סהכ: 0, הערות_לשורה: '' }]);
  };
  const updateCustomItem = (idx: number, field: string, value: string | number) => {
    setEditCustomItems(prev => {
      const items = [...prev];
      const item = { ...items[idx], [field]: value };
      const qty   = Number(item.כמות) || 0;
      const price = Math.abs(Number(item.מחיר_ליחידה) || 0);
      // הנחה_תשלום rows produce a negative line total so they reduce the order total.
      item.סהכ = item.סוג_שורה === 'הנחה_תשלום' ? -(qty * price) : (qty * price);
      items[idx] = item;
      return items;
    });
  };
  const removeCustomItem = (idx: number) => setEditCustomItems(prev => prev.filter((_, i) => i !== idx));

  // ── Live totals for items-edit modal ────────────────────────────────────────

  const editSubtotal = [...editItems, ...editPackages, ...editCustomItems].reduce((s, i) => s + i.סהכ, 0);
  const orderDiscountType = (order?.סוג_הנחה as 'ללא' | 'אחוז' | 'סכום') ?? 'ללא';
  const orderDiscountVal = order?.ערך_הנחה ?? 0;
  const editDiscount = orderDiscountType === 'אחוז'
    ? +(editSubtotal * orderDiscountVal / 100).toFixed(2)
    : orderDiscountType === 'סכום'
      ? Math.min(editSubtotal, orderDiscountVal)
      : 0;
  const editDelivery = order?.דמי_משלוח ?? 0;
  const editTotal = Math.max(0, editSubtotal - editDiscount + editDelivery);

  // ── Render ───────────────────────────────────────────────────────────────────

  if (loading) return <PageLoading />;
  if (!order) return <div className="text-center py-16" style={{ color: '#6B4A2D' }}>הזמנה לא נמצאה</div>;

  const customer = order.לקוחות;
  const custFullName = `${customer?.שם_פרטי || ''} ${customer?.שם_משפחה || ''}`.trim();
  const recipientIsCustomer =
    order.שם_מקבל === custFullName && (!order.טלפון_מקבל || order.טלפון_מקבל === customer?.טלפון);

  // Multi-recipient order: one customer paid, several people receive. Each
  // recipient has their own delivery row (their address, their courier, their
  // status) and their own share of the item lines.
  const orderRecipients = order.נמענים ?? [];
  const isMultiRecipient = orderRecipients.length > 0;
  const deliveryByRecipient = new Map(
    (order.משלוחים ?? [])
      .filter(d => d.נמען_id)
      .map(d => [d.נמען_id as string, d]),
  );
  const recipientNameById = new Map(orderRecipients.map(r => [r.id, r.שם_נמען]));
  const itemsByRecipient = new Map<string, typeof order.מוצרים_בהזמנה>();
  for (const item of order.מוצרים_בהזמנה || []) {
    const rid = item.נמען_id;
    if (!rid) continue;
    const bucket = itemsByRecipient.get(rid);
    if (bucket) bucket.push(item);
    else itemsByRecipient.set(rid, [item]);
  }
  const itemLabel = (item: OrderItem & { מוצרים_למכירה?: Product }) =>
    item.סוג_שורה === 'מארז'
      ? `מארז ${item.גודל_מארז ?? '?'} יח׳`
      : item.שם_פריט_מותאם || item.מוצרים_למכירה?.שם_מוצר || 'פריט';

  // VAT display logic — same rule as the new-order form: business customers
  // get an explicit VAT row + headline-with-VAT, because their סך_הכל_לתשלום
  // is stored pre-VAT (Morning adds 18% in the document). Private customers
  // already see VAT-inclusive prices throughout, so nothing to compute.
  // Satmar orders never show VAT regardless of customer type.
  const isBusinessForVat =
    (order.סוג_הזמנה as string | undefined) !== 'סאטמר' &&
    (customer?.סוג_לקוח === 'עסקי' ||
     customer?.סוג_לקוח === 'עסקי - קבוע' ||
     customer?.סוג_לקוח === 'עסקי - כמות');
  const VAT_RATE = 0.18;
  const baseTotal = order.סך_הכל_לתשלום || 0;
  const vatAmount = isBusinessForVat ? +(baseTotal * VAT_RATE).toFixed(2) : 0;
  const displayedTotal = isBusinessForVat ? +(baseTotal * (1 + VAT_RATE)).toFixed(2) : baseTotal;
  // While the edit-items modal is open, show the live total from the edit form state.
  const liveDisplayTotal = showEditItems
    ? (isBusinessForVat ? +(editTotal * (1 + VAT_RATE)).toFixed(2) : editTotal)
    : displayedTotal;

  // Only payments marked שולם — a ממתין row is a link that wasn't paid yet.
  const _payplusTotalPaid = paidTotal(order.תשלומים);
  const payplusBalance = +Math.max(0, liveDisplayTotal - _payplusTotalPaid).toFixed(2);

  // Safe, non-secret debug for the static PayPlus link (operators only — this
  // whole page is behind management auth). Helps verify the link baked into the
  // live build matches Vercel env, and whether the URL carries a request token.
  const payplusDebug = (() => {
    if (!PAYPLUS_STATIC_LINK) return { set: false, host: '', suffix: '', hasQuery: false };
    try {
      const u = new URL(PAYPLUS_STATIC_LINK);
      const seg = u.pathname.replace(/\/+$/, '').split('/').pop() || '';
      return { set: true, host: u.host, suffix: seg.slice(-6), hasQuery: u.search.length > 0 };
    } catch {
      return { set: true, host: 'INVALID_URL', suffix: '', hasQuery: false };
    }
  })();

  return (
    <div dir="rtl" className="max-w-6xl mx-auto space-y-5">
      {/* ════════ HEADER BAR ════════ */}
      <header
        className="rounded-2xl p-4 sm:p-5 flex flex-wrap items-start justify-between gap-4"
        style={{
          background: 'linear-gradient(180deg,#F8F6F2 0%,#FBF5E6 100%)',
          border: '1px solid #E8DED2',
          boxShadow: '0 1px 6px rgba(58,42,26,0.05)',
        }}
      >
        {/* Identity cluster */}
        <div className="flex items-start gap-3 min-w-0">
          <button
            onClick={() => router.back()}
            className="flex-shrink-0 mt-1 w-8 h-8 rounded-full flex items-center justify-center transition-colors hover:bg-stone-100"
            style={{ color: '#8B5E34' }}
            aria-label="חזרה"
            title="חזרה"
          >
            <Icon name="arrow" className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wider mb-1" style={{ color: '#9B7A5A' }}>הזמנה</p>
            <h1
              className="text-xl sm:text-2xl font-bold leading-none truncate"
              style={{ color: '#2B1A10', letterSpacing: '0.5px' }}
            >
              {order.מספר_הזמנה}
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {order.הזמנה_דחופה && <UrgentBadge />}
              <StatusBadge status={order.סטטוס_הזמנה} type="order" />
              <StatusBadge status={order.סטטוס_תשלום} type="payment" />
              {(order.סוג_הזמנה as string) === 'סאטמר' && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ backgroundColor: '#EFEAF5', color: '#6D28D9' }}>
                  סאטמר
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Total + delivery + actions */}
        <div className="flex items-start gap-4 sm:gap-6 ms-auto">
          <div className="text-right">
            <p className="text-[11px] uppercase tracking-wider mb-1" style={{ color: '#9B7A5A' }}>אספקה</p>
            <div className="flex items-center gap-1.5 text-sm font-medium" style={{ color: '#2B1A10' }}>
              <Icon name="calendar" className="w-3.5 h-3.5" />
              <span>{formatDate(order.תאריך_אספקה)}</span>
            </div>
            {order.שעת_אספקה && (
              <div className="flex items-center gap-1.5 text-xs mt-1" style={{ color: '#6B4A2D' }}>
                <Icon name="clock" className="w-3 h-3" />
                <span>{order.שעת_אספקה}</span>
              </div>
            )}
            {order.delivery_time_flexible && (
              <div className="text-xs mt-1 font-medium" style={{ color: '#2D6648' }}>גמיש</div>
            )}
          </div>
          <div className="text-right">
            <p className="text-[11px] uppercase tracking-wider mb-1" style={{ color: '#9B7A5A' }}>סכום</p>
            <p className="text-2xl sm:text-3xl font-bold leading-none" style={{ color: '#8B5E34', letterSpacing: '0.3px' }}>
              {formatCurrency(liveDisplayTotal)}
            </p>
            {isBusinessForVat && (
              <p className="text-[11px] mt-1" style={{ color: '#9B7A5A' }}>כולל מע״מ</p>
            )}
          </div>
          <div className="self-center flex flex-wrap items-center justify-end gap-2">
            {order.סטטוס_הזמנה === 'טיוטה' ? (
              <Link
                href={`/orders/new?draft=${order.id}`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-full transition-colors"
                style={{ backgroundColor: '#F5F0FA', color: '#5B21B6', border: '1px solid #DDD6FE' }}
              >
                <Icon name="edit" className="w-3.5 h-3.5" /> ערוך טיוטה
              </Link>
            ) : (
              <button
                type="button"
                onClick={openEdit}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-full transition-colors hover:bg-amber-50"
                style={{ border: '1px solid #C6A77D', color: '#8B5E34' }}
              >
                <Icon name="edit" className="w-3.5 h-3.5" /> עריכת הזמנה
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadSummary}
              disabled={downloadingSummary}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-full transition-colors hover:bg-amber-50 disabled:opacity-60"
              style={{ border: '1px solid #C6A77D', color: '#8B5E34' }}
              title="הורדת סיכום הזמנה כתמונה לשיתוף בוואטסאפ"
            >
              <Icon name="download" className="w-3.5 h-3.5" />
              {downloadingSummary ? 'מכין...' : 'הורדת סיכום הזמנה'}
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-full transition-colors hover:bg-rose-50"
              style={{ border: '1px solid #E7B7B0', color: '#B91C1C' }}
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden>
                <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M10 11v6M14 11v6" />
              </svg>
              מחיקת הזמנה
            </button>
          </div>
        </div>
      </header>

      {/* Draft notice */}
      {order.סטטוס_הזמנה === 'טיוטה' && (
        <div
          className="flex items-start gap-3 px-4 py-3 rounded-xl text-sm"
          style={{ backgroundColor: '#F5F0FA', border: '1px solid #DDD6FE', color: '#5B21B6' }}
        >
          <span className="text-base">📝</span>
          <div>
            <span className="font-semibold">טיוטה — ההזמנה לא אושרה עדיין.</span>
            <span className="mr-1">לחץ &quot;ערוך טיוטה&quot; כדי לסיים ולאשר.</span>
          </div>
        </div>
      )}

      {/* ════════ FINANCIAL DOCUMENTS — full width, above the main grid ═══ */}
      {(() => {
        const allInvoices = (order.חשבוניות ?? []) as InvRow[];
        const hasManualMorning = allInvoices.some(i => i.מקור === 'manual_morning');
        // The manual "send invoice to customer" action is only meaningful once
        // a document with a link exists for the order.
        const hasSendableInvoice = allInvoices.some(i => !!i.קישור_חשבונית);
        const manualWarning = hasManualMorning
          ? 'הזמנה זו סומנה כהופקה ידנית במורנינג. הפקה נוספת דרך המערכת עלולה ליצור כפילות. להמשיך בכל זאת?'
          : null;
        return (
          <>
            <FinancialActionsBar
              invoiceReceiptLoading={issuingDocType === 'invoice_receipt'}
              taxInvoiceLoading={issuingDocType === 'tax_invoice'}
              receiptLoading={issuingDocType === 'receipt'}
              busy={issuingDoc || savingManualDoc}
              hasManualMorning={hasManualMorning}
              onIssueInvoiceReceipt={async () => {
                if (manualWarning && !(await confirm(manualWarning))) return;
                setPreviewDocType('invoice_receipt');
              }}
              onIssueReceipt={async () => {
                if (manualWarning && !(await confirm(manualWarning))) return;
                setPreviewDocType('receipt');
              }}
              onIssueTaxInvoice={async () => {
                if (manualWarning && !(await confirm(manualWarning))) return;
                setPreviewDocType('tax_invoice');
              }}
              onMarkManualMorning={() => setShowManualMorningModal(true)}
              canSendInvoice={hasSendableInvoice}
              sendingInvoice={sendingInvoiceEmail}
              onSendInvoice={sendInvoiceToCustomer}
              onSendInvoiceWhatsapp={sendInvoiceWhatsapp}
              downloadingInvoice={downloadingInvoice}
              onDownloadInvoice={downloadInvoice}
            />
            <FinancialDocumentsList invoices={allInvoices} />
          </>
        );
      })()}

      {/* ════════ MAIN GRID ════════ */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Main column */}
        <div className="lg:col-span-2 space-y-5">

          {/* Greeting (highlighted card if set) */}
          {order.ברכה_טקסט && (
            <Card style={{ background: 'linear-gradient(180deg,#F8F6F2 0%,#FBF5E6 100%)' }}>
              <div className="flex items-start gap-3">
                <span className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center" style={{ backgroundColor: '#E8DED2', color: '#8B5E34' }}>
                  <Icon name="gift" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] uppercase tracking-wider mb-1" style={{ color: '#9B7A5A' }}>ברכה</p>
                  <p className="text-sm italic leading-relaxed" style={{ color: '#2B1A10' }}>
                    {order.ברכה_טקסט}
                  </p>
                </div>
              </div>
            </Card>
          )}

          {/* Combined: customer + delivery */}
          <Card>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              {/* Customer column */}
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: '#8B5E34' }}>לקוח</p>
                  {customer?.id && (
                    <button
                      type="button"
                      onClick={() => setEditCustomerId(customer.id)}
                      className="text-[11px] font-medium px-2 py-0.5 rounded-lg border transition-colors hover:bg-[#FAF7F2]"
                      style={{ borderColor: '#E8DED2', color: '#8B5E34' }}
                      title="עריכת פרטי הלקוח בלי לצאת מההזמנה"
                    >
                      עריכת לקוח
                    </button>
                  )}
                </div>
                <InfoField icon="user" label="שם">
                  {customer?.id ? (
                    <Link
                      href={`/customers/${customer.id}`}
                      className="font-semibold hover:underline"
                      style={{ color: '#8B5E34', textUnderlineOffset: '2px' }}
                    >
                      {customer.שם_פרטי} {customer.שם_משפחה}
                    </Link>
                  ) : (
                    <span className="font-semibold" style={{ color: '#2B1A10' }}>{customer?.שם_פרטי} {customer?.שם_משפחה}</span>
                  )}
                  {customer?.סוג_לקוח && (
                    <span className="ms-2"><StatusBadge status={customer.סוג_לקוח} type="customer" /></span>
                  )}
                </InfoField>
                <InfoField icon="phone" label="טלפון">
                  {customer?.טלפון ? (
                    <a href={`tel:${customer.טלפון}`} className="hover:underline" style={{ color: '#2B1A10' }}>{customer.טלפון}</a>
                  ) : <span style={{ color: '#9B7A5A' }}>—</span>}
                </InfoField>
                <InfoField icon="mail" label="אימייל">
                  {customer?.אימייל ? (
                    <a href={`mailto:${customer.אימייל}`} className="hover:underline break-all" style={{ color: '#2B1A10' }}>{customer.אימייל}</a>
                  ) : <span style={{ color: '#9B7A5A' }}>—</span>}
                </InfoField>
              </div>

              {/* Delivery column */}
              <div className="space-y-4 sm:border-r sm:pr-6" style={{ borderColor: '#E8DED2' }}>
                <p className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: '#8B5E34' }}>אספקה</p>
                <InfoField icon="truck" label="סוג">
                  <span className="font-medium">{order.סוג_אספקה}</span>
                  {order.מקור_ההזמנה && (
                    <span className="ms-2 text-xs" style={{ color: '#6B4A2D' }}>· מקור: {order.מקור_ההזמנה}</span>
                  )}
                </InfoField>
                {order.סוג_אספקה === 'משלוח' && isMultiRecipient ? (
                  <InfoField icon="user" label="נמענים">
                    <span className="font-medium">{orderRecipients.length} נמענים</span>
                    <span
                      className="ms-2 text-[11px] font-medium px-2 py-0.5 rounded-full"
                      style={{ backgroundColor: '#EFEAF5', color: '#5B21B6' }}
                    >
                      משלוח לכמה כתובות
                    </span>
                    <div className="mt-1 text-xs" style={{ color: '#6B4A2D' }}>
                      פירוט הכתובות והפריטים לכל נמען — בכרטיס &quot;נמענים&quot; למטה
                    </div>
                  </InfoField>
                ) : order.סוג_אספקה === 'משלוח' ? (
                  <>
                    <InfoField icon="user" label="מקבל">
                      <span className="font-medium">{order.שם_מקבל || '—'}</span>
                      <span
                        className="ms-2 text-[11px] font-medium px-2 py-0.5 rounded-full"
                        style={recipientIsCustomer
                          ? { backgroundColor: '#DBEAFE', color: '#1E40AF' }
                          : { backgroundColor: '#FEF3C7', color: '#92400E' }}
                      >
                        {recipientIsCustomer ? 'הלקוח המזמין' : 'מישהו אחר'}
                      </span>
                      {order.טלפון_מקבל && (
                        <div className="mt-1 text-xs" style={{ color: '#6B4A2D' }}>
                          <a href={`tel:${order.טלפון_מקבל}`} className="hover:underline">{order.טלפון_מקבל}</a>
                        </div>
                      )}
                    </InfoField>
                    {(order.כתובת_מקבל_ההזמנה || order.עיר) && (
                      <InfoField icon="pin" label="כתובת">
                        <span>{order.כתובת_מקבל_ההזמנה}{order.עיר ? `, ${order.עיר}` : ''}</span>
                      </InfoField>
                    )}
                    {order.הוראות_משלוח && (
                      <InfoField icon="note" label="הוראות">
                        <span className="text-xs leading-snug" style={{ color: '#4A2F1B' }}>{order.הוראות_משלוח}</span>
                      </InfoField>
                    )}

                    {/* Courier assignment + WhatsApp action. Shown on every
                        approved delivery order — when no משלוחים row exists
                        yet (e.g. a quote-converted order switched to משלוח),
                        PATCH /api/orders/[id]/courier creates it on the first
                        assignment. A draft gets its row only on finalize. */}
                    {!order.משלוח && order.סטטוס_הזמנה === 'טיוטה' ? (
                      <InfoField icon="truck" label="שליח">
                        <span className="text-xs" style={{ color: '#6B4A2D' }}>אפשר לשבץ שליח אחרי אישור הטיוטה</span>
                      </InfoField>
                    ) : (
                      <InfoField icon="truck" label="שליח">
                        <div className="flex flex-col gap-2 w-full">
                          <select
                            value={showNewCourier ? '__new__' : (order.משלוח?.courier_id ?? '')}
                            onChange={e => {
                              // The "__new__" sentinel opens the inline creation
                              // form instead of assigning — no value is written.
                              if (e.target.value === '__new__') { setShowNewCourier(true); return; }
                              setShowNewCourier(false);
                              assignCourier(e.target.value || null);
                            }}
                            disabled={savingCourier || creatingCourier}
                            className="text-[13px] h-9 px-2 rounded-lg border bg-white"
                            style={{ borderColor: '#E8DED2', color: '#2B1A10', minWidth: '12rem' }}
                          >
                            <option value="">— בחרי שליח —</option>
                            {courierOptions.map(c => (
                              <option key={c.id} value={c.id}>{c.שם_שליח}</option>
                            ))}
                            <option value="__new__">➕ שליח חדש…</option>
                          </select>

                          {showNewCourier && (
                            <div
                              className="flex flex-col gap-2 p-2.5 rounded-lg border"
                              style={{ borderColor: '#E8DED2', backgroundColor: '#F8F6F2', minWidth: '12rem' }}
                            >
                              <span className="text-[12px] font-medium" style={{ color: '#4A2F1B' }}>הוספת שליח חדש</span>
                              <input
                                type="text"
                                value={newCourier.שם_שליח}
                                onChange={e => setNewCourier(p => ({ ...p, שם_שליח: e.target.value }))}
                                placeholder="שם השליח *"
                                className="text-[13px] h-9 px-2 rounded-lg border bg-white"
                                style={{ borderColor: '#E8DED2', color: '#2B1A10' }}
                              />
                              <input
                                type="tel"
                                value={newCourier.טלפון_שליח}
                                onChange={e => setNewCourier(p => ({ ...p, טלפון_שליח: e.target.value }))}
                                placeholder="טלפון"
                                dir="ltr"
                                className="text-[13px] h-9 px-2 rounded-lg border bg-white text-right"
                                style={{ borderColor: '#E8DED2', color: '#2B1A10' }}
                              />
                              <input
                                type="email"
                                value={newCourier.אימייל_שליח}
                                onChange={e => setNewCourier(p => ({ ...p, אימייל_שליח: e.target.value }))}
                                placeholder="אימייל"
                                dir="ltr"
                                className="text-[13px] h-9 px-2 rounded-lg border bg-white text-right"
                                style={{ borderColor: '#E8DED2', color: '#2B1A10' }}
                              />
                              <span className="text-[11px]" style={{ color: '#6B4A2D' }}>חובה להזין טלפון או אימייל</span>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={createCourierAndAssign}
                                  disabled={creatingCourier || savingCourier}
                                  className="text-[12.5px] font-medium h-9 px-3 rounded-lg text-white transition-colors disabled:opacity-60"
                                  style={{ backgroundColor: '#8B5E34' }}
                                >
                                  {creatingCourier ? 'שומר…' : 'שמור ושבץ'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowNewCourier(false);
                                    setNewCourier({ שם_שליח: '', טלפון_שליח: '', אימייל_שליח: '' });
                                  }}
                                  disabled={creatingCourier}
                                  className="text-[12.5px] h-9 px-3 rounded-lg border bg-white transition-colors disabled:opacity-60"
                                  style={{ borderColor: '#E8DED2', color: '#4A2F1B' }}
                                >
                                  ביטול
                                </button>
                              </div>
                            </div>
                          )}
                          {order.משלוח?.שליחים && (
                            <div className="text-[12px]" style={{ color: '#4A2F1B' }}>
                              <span className="font-medium">{order.משלוח.שליחים.שם_שליח}</span>
                              {order.משלוח.שליחים.טלפון_שליח && (
                                <span className="ms-2" style={{ color: '#6B4A2D' }}>
                                  · <a href={`tel:${order.משלוח.שליחים.טלפון_שליח}`} className="hover:underline">{order.משלוח.שליחים.טלפון_שליח}</a>
                                </span>
                              )}
                            </div>
                          )}
                          {order.משלוח?.שליחים && (
                            order.משלוח.שליחים.טלפון_שליח ? (
                              <a
                                href={buildCourierWhatsappUrl() ?? '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center text-[12.5px] font-medium h-9 px-3 rounded-lg text-white transition-colors"
                                style={{ backgroundColor: '#25D366', width: 'fit-content' }}
                              >
                                שלח וואטסאפ לשליח
                              </a>
                            ) : (
                              <span className="text-[11.5px]" style={{ color: '#A8442D' }}>
                                אין מספר טלפון לשליח
                              </span>
                            )
                          )}
                        </div>
                      </InfoField>
                    )}
                  </>
                ) : (
                  <InfoField icon="note" label="פרטים">
                    <span className="text-xs" style={{ color: '#6B4A2D' }}>איסוף עצמי — ללא משלוח</span>
                  </InfoField>
                )}
              </div>
            </div>
          </Card>

          {/* Recipients — one card per person the order is delivered to */}
          {isMultiRecipient && (
            <Card>
              <CardHeader>
                <CardTitle>נמענים ({orderRecipients.length})</CardTitle>
                <div className="flex items-center gap-3">
                  <span className="text-xs hidden sm:inline" style={{ color: '#9B7A5A' }}>
                    משלוח נפרד לכל נמען · חשבונית ותשלום אחד להזמנה
                  </span>
                  {!editingRecipients && (
                    <button
                      onClick={openEditRecipients}
                      title="עריכת נמענים"
                      className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border font-medium transition-colors hover:bg-amber-50"
                      style={{ borderColor: '#C6A77D', color: '#8B5E34' }}
                    >
                      <Icon name="edit" className="w-3 h-3" /> עריכה
                    </button>
                  )}
                </div>
              </CardHeader>

              {editingRecipients ? (
                <div className="space-y-3">
                  {recipientDrafts.map((r, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border p-3"
                      style={{ borderColor: '#DDD0BC', backgroundColor: '#FAF7F0' }}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold" style={{ color: '#8B5E34' }}>נמען {idx + 1}</span>
                        <button
                          type="button"
                          onClick={() => removeRecipientDraft(idx)}
                          className="w-6 h-6 rounded-full flex items-center justify-center text-red-400 hover:bg-red-50 hover:text-red-600 transition-colors text-lg leading-none"
                        >
                          ×
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <FieldInput label="שם נמען" value={r.שם_נמען} onChange={v => updateRecipientDraft(idx, 'שם_נמען', v)} />
                        <FieldInput label="טלפון" value={r.טלפון_נמען} onChange={v => updateRecipientDraft(idx, 'טלפון_נמען', v)} />
                        <FieldInput label="כתובת" value={r.כתובת} onChange={v => updateRecipientDraft(idx, 'כתובת', v)} />
                        <FieldInput label="עיר" value={r.עיר} onChange={v => updateRecipientDraft(idx, 'עיר', v)} />
                        <FieldInput label="הוראות משלוח" value={r.הוראות_משלוח} onChange={v => updateRecipientDraft(idx, 'הוראות_משלוח', v)} />
                        <FieldInput label="ברכה" value={r.ברכה_טקסט} onChange={v => updateRecipientDraft(idx, 'ברכה_טקסט', v)} />
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <Button variant="outline" size="sm" onClick={addRecipientDraft}>+ הוסף נמען</Button>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={() => setEditingRecipients(false)} disabled={savingRecipients}>
                        ביטול
                      </Button>
                      <Button size="sm" onClick={saveRecipients} disabled={savingRecipients}>
                        {savingRecipients ? 'שומר…' : 'שמירה'}
                      </Button>
                    </div>
                  </div>
                  <p className="text-xs" style={{ color: '#9B7A5A' }}>
                    שינוי כתובת מתעדכן גם במשלוח של אותו נמען. לא ניתן להסיר נמען שהמשלוח אליו כבר נאסף או נמסר.
                  </p>
                </div>
              ) : (
              <>
              {(() => {
                // Courier panel: one courier for every address, plus a
                // WhatsApp button per courier with all of their open stops.
                const stops = order.משלוחים ?? [];
                if (stops.length === 0) {
                  return (
                    <p className="text-xs mb-3" style={{ color: '#6B4A2D' }}>
                      אפשר לשבץ שליחים אחרי אישור ההזמנה
                    </p>
                  );
                }
                const groups = new Map<string, { name: string; count: number }>();
                for (const s of stops) {
                  if (!s.courier_id || s.סטטוס_משלוח === 'נמסר') continue;
                  const g = groups.get(s.courier_id);
                  if (g) g.count += 1;
                  else groups.set(s.courier_id, { name: s.שליחים?.שם_שליח || 'שליח', count: 1 });
                }
                const unassigned = stops.filter(s => !s.courier_id && s.סטטוס_משלוח !== 'נמסר').length;
                return (
                  <div className="rounded-xl border p-3 mb-3 space-y-3" style={{ borderColor: '#E8DED2', backgroundColor: '#FBF8F3' }}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold" style={{ color: '#4A2F1B' }}>שליח אחד לכל הכתובות:</span>
                      <select
                        value={allStopsCourier}
                        onChange={e => setAllStopsCourier(e.target.value)}
                        disabled={stopCourierBusy !== null}
                        className="text-[12.5px] h-9 px-2 rounded-lg border bg-white disabled:opacity-60"
                        style={{ borderColor: '#E8DED2', color: '#4A2F1B' }}
                      >
                        <option value="">— בחרי שליח —</option>
                        {courierOptions.map(c => (
                          <option key={c.id} value={c.id}>{c.שם_שליח}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => allStopsCourier && assignStopCourier(allStopsCourier)}
                        disabled={!allStopsCourier || stopCourierBusy !== null}
                        className="text-[12.5px] font-medium h-9 px-3 rounded-lg text-white disabled:opacity-50"
                        style={{ backgroundColor: '#8B5E34' }}
                      >
                        {stopCourierBusy === 'all' ? 'משבץ…' : `שבצי לכל ${stops.length} הכתובות`}
                      </button>
                    </div>
                    <p className="text-[11.5px]" style={{ color: '#9B7A5A' }}>
                      או בחרי שליח אחר לכל נמען ברשימה למטה.
                      {unassigned > 0 && <span style={{ color: '#A8442D' }}> {unassigned} כתובות עדיין בלי שליח.</span>}
                    </p>
                    {groups.size > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {Array.from(groups.entries()).map(([cid, g]) => (
                          <button
                            key={cid}
                            type="button"
                            onClick={() => sendStopsToCourier({ courier_id: cid })}
                            disabled={stopCourierBusy !== null}
                            className="inline-flex items-center text-[12.5px] font-medium h-9 px-3 rounded-lg text-white disabled:opacity-60"
                            style={{ backgroundColor: '#25D366' }}
                          >
                            {stopCourierBusy === `wa-${cid}`
                              ? 'מכין הודעה…'
                              : `שלח וואטסאפ ל${g.name} · ${g.count === 1 ? 'כתובת אחת' : `${g.count} כתובות`}`}
                          </button>
                        ))}
                      </div>
                    )}
                    {blockedWaUrl && (
                      <a
                        href={blockedWaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setBlockedWaUrl(null)}
                        className="inline-block text-[12.5px] font-medium underline"
                        style={{ color: '#15803D' }}
                      >
                        הדפדפן חסם את החלון — לחצי כאן לפתיחת הוואטסאפ
                      </a>
                    )}
                  </div>
                );
              })()}
              <ul className="space-y-3">
                {orderRecipients.map((r, idx) => {
                  const stop = deliveryByRecipient.get(r.id);
                  const lines = itemsByRecipient.get(r.id) ?? [];
                  const address = [r.כתובת, r.עיר].filter(Boolean).join(', ');
                  return (
                    <li
                      key={r.id}
                      className="rounded-xl border p-3 sm:p-4"
                      style={{ borderColor: '#E8DED2', backgroundColor: '#FFFFFF' }}
                    >
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold" style={{ color: '#9B7A5A' }}>{idx + 1}.</span>
                            <span className="text-sm font-semibold" style={{ color: '#2B1A10' }}>{r.שם_נמען}</span>
                            {r.טלפון_נמען && (
                              <a href={`tel:${r.טלפון_נמען}`} className="text-xs hover:underline" style={{ color: '#6B4A2D' }}>
                                {r.טלפון_נמען}
                              </a>
                            )}
                          </div>
                          <p className="text-xs mt-1" style={{ color: address ? '#4A2F1B' : '#A8442D' }}>
                            {address || 'אין כתובת'}
                          </p>
                          {r.הוראות_משלוח && (
                            <p className="text-xs mt-1" style={{ color: '#6B4A2D' }}>הוראות: {r.הוראות_משלוח}</p>
                          )}
                          {r.ברכה_טקסט && (
                            <p className="text-xs mt-1 italic" style={{ color: '#6B4A2D' }}>ברכה: {r.ברכה_טקסט}</p>
                          )}
                        </div>
                        <div className="flex flex-col items-end gap-1 flex-shrink-0">
                          {stop ? (
                            <StatusBadge status={stop.סטטוס_משלוח} />
                          ) : (
                            <span className="text-[11px]" style={{ color: '#A8442D' }}>אין משלוח</span>
                          )}
                          {stop?.id && (
                            <select
                              value={stop.courier_id ?? ''}
                              onChange={e => assignStopCourier(e.target.value || null, stop.id)}
                              disabled={stopCourierBusy !== null}
                              aria-label={`שליח עבור ${r.שם_נמען}`}
                              className="text-[12px] h-8 px-2 rounded-lg border bg-white disabled:opacity-60"
                              style={{ borderColor: '#E8DED2', color: '#4A2F1B' }}
                            >
                              <option value="">— שליח —</option>
                              {courierOptions.map(c => (
                                <option key={c.id} value={c.id}>{c.שם_שליח}</option>
                              ))}
                            </select>
                          )}
                          {stop?.id && stop.courier_id && (
                            <button
                              type="button"
                              onClick={() => sendStopsToCourier({ delivery_id: stop.id as string })}
                              disabled={stopCourierBusy !== null}
                              className="text-[11.5px] font-medium px-2 py-1 rounded-lg text-white disabled:opacity-60"
                              style={{ backgroundColor: '#25D366' }}
                            >
                              {stopCourierBusy === `wa-${stop.id}` ? 'מכין…' : 'וואטסאפ לשליח (רק נמען זה)'}
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 pt-2 border-t" style={{ borderColor: '#F0EAE0' }}>
                        {lines.length === 0 ? (
                          <p className="text-xs" style={{ color: '#A8442D' }}>לא שויכו פריטים לנמען זה</p>
                        ) : (
                          <ul className="flex flex-wrap gap-x-4 gap-y-1">
                            {lines.map(item => (
                              <li key={item.id} className="text-xs" style={{ color: '#4A2F1B' }}>
                                {itemLabel(item)}
                                <span style={{ color: '#9B7A5A' }}> × {item.כמות}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              </>
              )}
            </Card>
          )}

          {/* Notes */}
          {order.הערות_להזמנה && (
            <Card>
              <div className="flex items-start gap-3">
                <span className="flex-shrink-0 mt-0.5" style={{ color: '#9B7A5A' }}><Icon name="note" /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] uppercase tracking-wider mb-1" style={{ color: '#9B7A5A' }}>הערות</p>
                  <p className="text-sm leading-relaxed" style={{ color: '#2B1A10' }}>{order.הערות_להזמנה}</p>
                </div>
              </div>
            </Card>
          )}

          {/* Items list */}
          <Card>
            <CardHeader>
              <CardTitle>פריטים</CardTitle>
              <button
                onClick={openEditItems}
                title="עריכת מוצרים"
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border font-medium transition-colors hover:bg-amber-50"
                style={{ borderColor: '#C6A77D', color: '#8B5E34' }}
              >
                <Icon name="edit" className="w-3 h-3" /> עריכה
              </button>
            </CardHeader>
            {(!order.מוצרים_בהזמנה || order.מוצרים_בהזמנה.length === 0) ? (
              <p className="text-sm text-center py-6" style={{ color: '#9B7A5A' }}>אין פריטים בהזמנה</p>
            ) : (
              <ul className="space-y-2">
                {order.מוצרים_בהזמנה.map(item => {
                  const isPackage = item.סוג_שורה === 'מארז';
                  const isCustom = item.סוג_שורה === 'מוצר_ידני' || item.סוג_שורה === 'תוספת_תשלום';
                  const pfList = item.בחירת_פטיפורים_בהזמנה || [];
                  const isExpanded = expandedPackages.has(item.id);
                  const name = isPackage
                    ? (() => {
                        const pkg = packages.find(p => p.גודל_מארז === item.גודל_מארז);
                        const base = pkg?.שם_מארז || 'מארז פטיפורים';
                        const size = item.גודל_מארז ?? pkg?.גודל_מארז ?? '?';
                        return `${base} · ${size} יח׳`;
                      })()
                    : isCustom
                      ? (item.שם_פריט_מותאם || 'פריט ידני')
                      : ((() => {
                          // Order items inserted via the WooCommerce webhook
                          // sometimes arrive with a null מוצר_id (auto-create
                          // fell through). The webhook then writes the WC name
                          // into הערות_לשורה — surface that here as the
                          // primary display name instead of "—" so the operator
                          // still sees what was ordered.
                          const linked = (item as OrderItem & { מוצרים_למכירה?: { שם_מוצר: string } }).מוצרים_למכירה?.שם_מוצר;
                          if (linked) return linked;
                          const note = (item as OrderItem).הערות_לשורה ?? '';
                          const wcMatch = note.match(/^מוצר מהאתר:\s*(.+?)(?:\s*\(SKU\b|$)/);
                          if (wcMatch) return wcMatch[1].trim();
                          return 'מוצר לא מזוהה';
                        })());
                  return (
                    <li
                      key={item.id}
                      className="rounded-xl border transition-colors"
                      style={{ borderColor: '#E8DED2', backgroundColor: '#FFFFFF' }}
                    >
                      <div className="flex items-center gap-3 p-3 sm:p-4">
                        {isPackage ? (
                          <button
                            type="button"
                            onClick={() => togglePackage(item.id)}
                            className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center transition-all hover:bg-stone-100"
                            style={{ color: '#8B5E34' }}
                            aria-label={isExpanded ? 'סגור פטיפורים' : 'פתח פטיפורים'}
                          >
                            <Icon
                              name="chevron"
                              className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            />
                          </button>
                        ) : (
                          <span className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center" style={{ backgroundColor: '#FAF7F0', color: '#9B7A5A' }}>
                            ●
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold truncate" style={{ color: '#2B1A10' }} title={name}>
                              {name}
                            </span>
                            {isPackage && (
                              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full" style={{ backgroundColor: '#FEF3C7', color: '#92400E' }}>
                                מארז
                              </span>
                            )}
                            {isMultiRecipient && (
                              <span
                                className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                                style={item.נמען_id
                                  ? { backgroundColor: '#EFEAF5', color: '#5B21B6' }
                                  : { backgroundColor: '#FEF3C7', color: '#92400E' }}
                              >
                                {item.נמען_id
                                  ? (recipientNameById.get(item.נמען_id) || 'נמען')
                                  : 'כל ההזמנה'}
                              </span>
                            )}
                            {isCustom && (() => {
                              const isDiscount = item.סוג_שורה === 'תוספת_תשלום' && (item.מחיר_ליחידה ?? 0) < 0;
                              const badgeStyle = isDiscount
                                ? { backgroundColor: '#DCFCE7', color: '#15803D' }
                                : item.סוג_שורה === 'תוספת_תשלום'
                                  ? { backgroundColor: '#FEE2E2', color: '#8A3228' }
                                  : { backgroundColor: '#EFEAF5', color: '#5B21B6' };
                              const badgeLabel = isDiscount ? 'הנחה' : item.סוג_שורה === 'תוספת_תשלום' ? 'תוספת תשלום' : 'מוצר ידני';
                              return (
                                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full" style={badgeStyle}>
                                  {badgeLabel}
                                </span>
                              );
                            })()}
                          </div>
                          <div className="flex items-center gap-2 mt-1 text-xs" style={{ color: '#6B4A2D' }}>
                            <span>{item.כמות} × {formatCurrency(item.מחיר_ליחידה)}</span>
                            {item.הערות_לשורה && (
                              <span className="truncate" title={item.הערות_לשורה}>· {item.הערות_לשורה}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex-shrink-0 text-left">
                          {(item.סהכ ?? 0) < 0 ? (
                            <span className="text-sm font-bold tabular-nums" style={{ color: '#15803D' }}>
                              −{formatCurrency(Math.abs(item.סהכ ?? 0))}
                            </span>
                          ) : (
                            <span className="text-sm font-bold tabular-nums" style={{ color: '#8B5E34' }}>
                              {formatCurrency(item.סהכ)}
                            </span>
                          )}
                        </div>
                      </div>
                      {isPackage && isExpanded && pfList.length > 0 && (
                        <div className="px-4 pb-3 pt-1 border-t" style={{ borderColor: '#F5ECD8' }}>
                          <p className="text-[11px] uppercase tracking-wider mb-2" style={{ color: '#9B7A5A' }}>סוגי פטיפורים</p>
                          <div className="flex flex-wrap gap-1.5">
                            {pfList.map(sel => (
                              <span
                                key={sel.id}
                                className="text-xs px-2.5 py-1 rounded-full font-medium"
                                style={{ backgroundColor: '#E8DED2', color: '#4A2F1B' }}
                              >
                                {sel.סוגי_פטיפורים?.שם_פטיפור} <span className="opacity-60">×{sel.כמות}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {isPackage && isExpanded && pfList.length === 0 && (
                        <div className="px-4 pb-3 pt-1 border-t text-xs" style={{ borderColor: '#F5ECD8', color: '#9B7A5A' }}>
                          לא נבחרו סוגי פטיפורים למארז זה
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        {/* ════════ SIDEBAR ════════ */}
        <aside className="space-y-5 lg:sticky lg:top-5 lg:self-start">

          {/* Financial summary — hero card */}
          <Card style={{ background: 'linear-gradient(180deg,#F8F6F2 0%,#FBF5E6 100%)' }}>
            <p className="text-[11px] uppercase tracking-wider mb-3 font-semibold" style={{ color: '#8B5E34' }}>סיכום כספי</p>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between">
                <dt style={{ color: '#6B4A2D' }}>לפני הנחה</dt>
                <dd className="tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(order.סכום_לפני_הנחה)}</dd>
              </div>
              {(order.סכום_הנחה || 0) > 0 && (
                <div className="flex justify-between" style={{ color: '#B91C1C' }}>
                  <dt>הנחה{order.סוג_הנחה === 'אחוז' ? ` (${order.ערך_הנחה}%)` : ''}</dt>
                  <dd className="tabular-nums">−{formatCurrency(order.סכום_הנחה)}</dd>
                </div>
              )}
              {/* Item-level discounts (negative תוספת_תשלום rows) */}
              {(() => {
                const discountItems = (order.מוצרים_בהזמנה ?? []).filter(i =>
                  i.סוג_שורה === 'תוספת_תשלום' && (i.מחיר_ליחידה ?? 0) < 0,
                );
                if (discountItems.length === 0) return null;
                const discountTotal = discountItems.reduce((s, i) => s + Math.abs(i.סהכ ?? 0), 0);
                return (
                  <div className="flex justify-between" style={{ color: '#15803D' }}>
                    <dt>הנחות / הורדות בפריטים</dt>
                    <dd className="tabular-nums">−{formatCurrency(discountTotal)}</dd>
                  </div>
                );
              })()}
              {(order.דמי_משלוח || 0) > 0 && (
                <div className="flex justify-between">
                  <dt style={{ color: '#6B4A2D' }}>דמי משלוח</dt>
                  <dd className="tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(order.דמי_משלוח)}</dd>
                </div>
              )}
              {isBusinessForVat && (
                <>
                  <div className="flex justify-between pt-2" style={{ borderTop: '1px dashed #E8DED2' }}>
                    <dt style={{ color: '#6B4A2D' }}>סה״כ לפני מע״מ</dt>
                    <dd className="tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(baseTotal)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: '#6B4A2D' }}>מע״מ 18%</dt>
                    <dd className="tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(vatAmount)}</dd>
                  </div>
                </>
              )}
            </dl>
            <div
              className="mt-4 pt-3 flex items-baseline justify-between"
              style={{ borderTop: '1px solid #E7D2A6' }}
            >
              <span className="text-xs uppercase tracking-wider font-semibold" style={{ color: '#6B4A2D' }}>
                {isBusinessForVat ? 'סה״כ כולל מע״מ' : 'סך הכל'}
              </span>
              <span className="text-2xl font-bold tabular-nums" style={{ color: '#8B5E34' }}>
                {formatCurrency(liveDisplayTotal)}
              </span>
            </div>
            {order.אופן_תשלום && (
              <p className="text-[11px] mt-2" style={{ color: '#9B7A5A' }}>
                אמצעי תשלום: <span style={{ color: '#6B4A2D' }}>{order.אופן_תשלום}</span>
              </p>
            )}
            {/* Balance due — shown only when payments exist but don't cover the full total */}
            {(() => {
              const totalPaid = paidTotal(order.תשלומים);
              const balance = +(liveDisplayTotal - totalPaid).toFixed(2);
              if (totalPaid <= 0 || balance <= 0.01) return null;
              return (
                <div className="mt-3 pt-3 space-y-1.5 text-sm" style={{ borderTop: '1px solid #E7D2A6' }}>
                  <div className="flex justify-between">
                    <span style={{ color: '#6B4A2D' }}>שולם</span>
                    <span className="tabular-nums" style={{ color: '#2B1A10' }}>{formatCurrency(totalPaid)}</span>
                  </div>
                  <div className="flex justify-between font-bold" style={{ color: '#B91C1C' }}>
                    <span>יתרה לתשלום</span>
                    <span className="tabular-nums">{formatCurrency(balance)}</span>
                  </div>
                </div>
              );
            })()}
            {/* Customer summary email — button label and pulse derive from a
                CONTENT-KEY diff between the current items and the snapshot of
                what was sent in the last customer summary email. Comparing
                totals isn't enough: an added item plus an offsetting discount
                row would leave the total unchanged but the customer would
                still be missing the update. */}
            {(() => {
              const customerEmail = (order.לקוחות as Customer | null)?.אימייל;
              if (!customerEmail) return null;

              const sentAt        = order.summary_email_sent_at as string | null | undefined;
              const sentSnapshot  = (order as { summary_email_sent_items_snapshot?: { key?: string }[] | null })
                .summary_email_sent_items_snapshot;
              // Key off the snapshot itself rather than summary_email_sent_at
              // — the at/total columns may be missing on envs where migration
              // 042 isn't applied, but the snapshot (migration 043, the only
              // one that actually has to exist) is the authoritative record
              // that a summary has been sent to this customer.
              const summarySent   = Array.isArray(sentSnapshot);
              const currentItems  = (order.מוצרים_בהזמנה || []) as unknown as Record<string, unknown>[];

              // Items added (or removed) since the last summary. We only
              // pulse on additions per the spec, but a removal also means
              // "something the customer should know about", so it counts.
              const hasUnsentChanges = (() => {
                if (!summarySent || !Array.isArray(sentSnapshot)) return false;
                const prevKeyList = sentSnapshot.map(s => s?.key).filter(Boolean) as string[];
                const prevKeys    = new Set(prevKeyList);
                const currKeys    = currentItems.map(getOrderItemContentKey);
                if (currKeys.some(k => !prevKeys.has(k))) return true;
                const currKeySet = new Set(currKeys);
                if (prevKeyList.some(k => !currKeySet.has(k))) return true;
                return false;
              })();

              const label = sendingSummaryEmail
                ? 'שולח...'
                : !summarySent
                  ? 'שליחת דוח ללקוח'
                  : hasUnsentChanges
                    ? 'שלח סיכום הזמנה מעודכן'
                    : 'שליחת דוח ללקוח שוב';

              const prominent = hasUnsentChanges;

              return (
                <div className="mt-3 pt-3 space-y-2" style={{ borderTop: '1px solid #E7D2A6' }}>
                  {hasUnsentChanges && (
                    <div
                      className="rounded-lg px-3 py-2 text-xs leading-snug"
                      style={{ backgroundColor: '#FEF3C7', border: '1px solid #F59E0B', color: '#92400E' }}
                    >
                      ההזמנה השתנתה מאז הסיכום האחרון שנשלח ללקוח
                      {sentAt && (
                        <span className="block mt-0.5 opacity-75">
                          נשלח: {new Date(sentAt).toLocaleDateString('he-IL')}
                          {order.summary_email_sent_total != null && (
                            <> — {formatCurrency(order.summary_email_sent_total)}</>
                          )}
                        </span>
                      )}
                    </div>
                  )}
                  <button
                    onClick={() => void sendSummaryEmail()}
                    disabled={sendingSummaryEmail}
                    className={`w-full text-xs font-medium py-2 px-3 rounded-lg transition-all disabled:opacity-50 ${prominent ? 'animate-pulse' : ''}`}
                    style={{
                      backgroundColor: prominent ? '#8B5E34' : '#F5ECD8',
                      color:           prominent ? '#fff'    : '#6B4A2D',
                      border:          prominent ? '1px solid #6B4A2D' : '1px solid #DDD0BC',
                      boxShadow:       prominent ? '0 0 0 3px rgba(245, 158, 11, 0.25)' : 'none',
                    }}
                  >
                    {label}
                  </button>
                </div>
              );
            })()}
          </Card>

          {/* Profit (admin only — the card hides itself for everyone else) */}
          <OrderProfitCard
            orderId={order.id}
            version={`${order.סך_הכל_לתשלום}|${(order.מוצרים_בהזמנה ?? []).map(i => `${i.id}:${i.כמות}:${i.סהכ}`).join(',')}`}
          />

          {/* Order status timeline */}
          <Card>
            <p className="text-[11px] uppercase tracking-wider mb-4 font-semibold" style={{ color: '#8B5E34' }}>סטטוס הזמנה</p>
            <StatusTimeline
              statuses={ORDER_STATUSES}
              current={order.סטטוס_הזמנה}
              disabled={updatingStatus}
              onPick={updateStatus}
            />
          </Card>

          {/* Payment status — horizontal pills */}
          <Card>
            <p className="text-[11px] uppercase tracking-wider mb-3 font-semibold" style={{ color: '#8B5E34' }}>סטטוס תשלום</p>
            <div className="flex flex-wrap gap-1.5">
              {(['ממתין', 'שולם', 'חלקי', 'בוטל'] as const).map(s => {
                const isActive = order.סטטוס_תשלום === s;
                return (
                  <button
                    key={s}
                    onClick={() => (s === 'חלקי' ? setShowPartialForm(true) : updatePaymentStatus(s))}
                    disabled={isActive && s !== 'חלקי'}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
                      isActive
                        ? PAYMENT_PILL[s] || 'bg-stone-200 text-stone-800 ring-1 ring-stone-300'
                        : 'bg-white text-stone-500 ring-1 ring-stone-200 hover:bg-stone-50 hover:text-stone-700'
                    }`}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
            {(showPartialForm || order.סטטוס_תשלום === 'חלקי') && (
              <PartialPaymentForm
                balance={payplusBalance}
                busy={savingPayment}
                onSave={recordPartialPayment}
                onCancel={order.סטטוס_תשלום === 'חלקי' ? undefined : () => setShowPartialForm(false)}
              />
            )}
            {payplusBalance > 0.01 && (
              <div className="mt-2 space-y-2">
                {/* Static (non-API) PayPlus payment page — temporary flow while
                    the PayPlus REST API is not yet enabled for the account. */}
                {PAYPLUS_STATIC_LINK ? (
                  <div className="rounded-lg p-2.5 space-y-2" style={{ backgroundColor: '#EAF0E7', border: '1px solid #B7E0C0' }}>
                    <a
                      href={PAYPLUS_STATIC_LINK}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block w-full px-3 py-2 rounded-lg text-xs font-semibold text-center"
                      style={{ backgroundColor: '#33623a', color: '#FFFFFF' }}
                    >
                      פתח דף תשלום PayPlus
                    </a>
                    <p className="text-[11px] leading-5" style={{ color: '#4B6B54' }}>
                      לתשלום בדף PayPlus. יש למלא שם, טלפון, מספר הזמנה וסכום לתשלום.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(String(order.מספר_הזמנה ?? ''))
                            .then(() => { setCopiedOrderNum(true); setTimeout(() => setCopiedOrderNum(false), 2000); })
                            .catch(() => {});
                        }}
                        className="flex-1 py-1.5 rounded-md text-[11px] font-semibold"
                        style={{ backgroundColor: copiedOrderNum ? '#DCFCE7' : '#FFFFFF', color: '#33623a', border: '1px solid #B7E0C0' }}
                      >
                        {copiedOrderNum ? '✓ הועתק' : `מס׳ הזמנה: ${order.מספר_הזמנה ?? ''}`}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(payplusBalance.toFixed(2))
                            .then(() => { setCopiedAmount(true); setTimeout(() => setCopiedAmount(false), 2000); })
                            .catch(() => {});
                        }}
                        className="flex-1 py-1.5 rounded-md text-[11px] font-semibold"
                        style={{ backgroundColor: copiedAmount ? '#DCFCE7' : '#FFFFFF', color: '#33623a', border: '1px solid #B7E0C0' }}
                      >
                        {copiedAmount ? '✓ הועתק' : `סכום: ₪${payplusBalance.toFixed(2)}`}
                      </button>
                    </div>
                    {/* Operator-only debug (no secrets) — verify the live link
                        matches Vercel env after redeploy. */}
                    <div className="pt-1.5 mt-0.5 text-[11px] leading-4" dir="ltr" style={{ color: '#8FA897', borderTop: '1px dashed #BDD5C0' }}>
                      <div>src: NEXT_PUBLIC_PAYPLUS_STATIC_PAYMENT_LINK</div>
                      <div>host: {payplusDebug.host} · uid…{payplusDebug.suffix} · query: {payplusDebug.hasQuery ? 'yes ⚠' : 'none'}</div>
                      <div>api button: {PAYPLUS_API_ENABLED ? 'enabled' : 'disabled'}</div>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-center px-2 py-2 rounded-lg" style={{ backgroundColor: '#FEF3C7', color: '#92400E', border: '1px solid #FDE68A' }}>
                    קישור PayPlus לא מוגדר — הוסף NEXT_PUBLIC_PAYPLUS_STATIC_PAYMENT_LINK בהגדרות הסביבה.
                  </p>
                )}

                {/* API-generated per-order link — hidden until PayPlus enables
                    REST API access (NEXT_PUBLIC_PAYPLUS_API_ENABLED=true). */}
                {PAYPLUS_API_ENABLED && (
                  <>
                    <button
                      type="button"
                      onClick={handleCreatePayPlusLink}
                      disabled={creatingPayplusLink}
                      className="w-full px-3 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60"
                      style={{ backgroundColor: '#2A5C38', color: '#FFFFFF' }}
                    >
                      {creatingPayplusLink ? 'יוצר קישור…' : 'צור קישור PayPlus (API)'}
                    </button>

                    {payplusLink && (
                      <div className="rounded-lg p-2.5 space-y-2" style={{ backgroundColor: '#EAF0E7', border: '1px solid #B7E0C0' }}>
                        <p className="text-[11px] font-medium break-all" dir="ltr" style={{ color: '#33623a' }}>{payplusLink}</p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(payplusLink)
                                .then(() => { setPayplusLinkCopied(true); setTimeout(() => setPayplusLinkCopied(false), 2000); })
                                .catch(() => {});
                            }}
                            className="flex-1 py-1.5 rounded-md text-xs font-semibold"
                            style={{ backgroundColor: payplusLinkCopied ? '#DCFCE7' : '#FFFFFF', color: '#33623a', border: '1px solid #B7E0C0' }}
                          >
                            {payplusLinkCopied ? '✓ הועתק' : 'העתק קישור'}
                          </button>
                          <a
                            href={payplusLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 py-1.5 rounded-md text-xs font-semibold text-center"
                            style={{ backgroundColor: '#33623a', color: '#FFFFFF' }}
                          >
                            פתח קישור
                          </a>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </Card>

          {/* Payments */}
          {order.תשלומים && order.תשלומים.length > 0 && (
            <Card>
              <p className="text-[11px] uppercase tracking-wider mb-3 font-semibold" style={{ color: '#8B5E34' }}>תשלומים</p>
              <ul className="space-y-1.5">
                {order.תשלומים.map(p => (
                  <li
                    key={p.id}
                    className="flex justify-between items-center text-sm px-3 py-2 rounded-lg"
                    style={{ backgroundColor: '#FAF7F0' }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate" style={{ color: '#2B1A10' }}>{p.אמצעי_תשלום}</div>
                      <div className="text-[11px]" style={{ color: '#9B7A5A' }}>{formatDate(p.תאריך_תשלום)}</div>
                    </div>
                    <span className="flex items-center gap-2 flex-shrink-0">
                      {p.סטטוס_תשלום !== 'שולם' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ backgroundColor: '#FFF4E0', color: '#8B5E34' }}>{p.סטטוס_תשלום || 'ממתין'}</span>
                      )}
                      <span className="font-semibold tabular-nums" style={{ color: '#8B5E34' }}>{formatCurrency(p.סכום)}</span>
                      {p.סטטוס_תשלום === 'שולם' && (
                        <button
                          type="button"
                          onClick={() => removePayment(p.id)}
                          className="text-[11px] px-1.5 rounded hover:bg-red-50"
                          style={{ color: '#B91C1C' }}
                          aria-label="מחיקת תשלום"
                          title="מחיקת תשלום שנרשם בטעות"
                        >✕</button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* Financial documents moved out of the aside — see <FinancialActionsBar />
              and <FinancialDocumentsList /> rendered full-width above the main grid. */}

          {/* ── משימות לעובדים ── */}
          <Card>
            <div className="flex items-center justify-between mb-3">
              <p className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: '#8B5E34' }}>
                משימות לעובדים
                {orderTasks.length > 0 && (
                  <span className="mr-1.5 px-1.5 py-0.5 rounded-full text-[11px]" style={{ backgroundColor: '#F4E8D8', color: '#7A4820' }}>
                    {orderTasks.length}
                  </span>
                )}
              </p>
              <button
                onClick={() => setShowAddTaskModal(true)}
                className="text-[11px] px-2.5 py-1 rounded-lg font-medium"
                style={{ backgroundColor: '#F4E8D8', color: '#7A4820', border: '1px solid #EDD9B4' }}
              >
                + משימה
              </button>
            </div>
            {orderTasks.length === 0 ? (
              <p className="text-[12px] text-center py-3" style={{ color: '#B0A090' }}>אין משימות להזמנה זו</p>
            ) : (
              <ul className="space-y-1.5">
                {orderTasks.map(task => {
                  const sCfg: Record<WorkTask['סטטוס'], { bg: string; fg: string }> = {
                    'ממתין':  { bg: '#EAF0F5', fg: '#1E4E8C' },
                    'בעבודה': { bg: '#FBF5E6', fg: '#7A5820' },
                    'הושלם':  { bg: '#EAF0E7', fg: '#2A5C38' },
                    'בוטל':   { bg: '#F0EAE8', fg: '#8A3228' },
                  };
                  const sc = sCfg[task.סטטוס];
                  const isDone = task.סטטוס === 'הושלם' || task.סטטוס === 'בוטל';
                  return (
                    <li
                      key={task.id}
                      className="flex items-start gap-2 px-2.5 py-2 rounded-lg text-[12px]"
                      style={{ backgroundColor: '#FAF7F0', opacity: isDone ? 0.65 : 1 }}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium leading-snug" style={{ color: '#2B1A10' }}>{task.שם_משימה}</p>
                        {task.עובדים && (
                          <p className="text-[11.5px] mt-0.5" style={{ color: '#8A7664' }}>{task.עובדים.שם_עובד}</p>
                        )}
                        {task.תאריך_יעד && (
                          <p className="text-[11.5px]" style={{ color: '#8A7664' }}>{task.שעת_יעד ? `${task.שעת_יעד} · ` : ''}{formatDate(task.תאריך_יעד)}</p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1 flex-shrink-0">
                        <span className="text-[11px] font-bold px-1.5 py-0.5 rounded" style={{ backgroundColor: sc.bg, color: sc.fg }}>
                          {task.סטטוס}
                        </span>
                        {!isDone && (
                          <button
                            onClick={() => handleOrderTaskStatusChange(task.id, task.סטטוס === 'ממתין' ? 'בעבודה' : 'הושלם')}
                            className="text-[11px] px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: '#F4E8D8', color: '#7A4820' }}
                          >
                            {task.סטטוס === 'ממתין' ? '← בעבודה' : '← הושלם'}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </aside>
      </div>

      <CustomerEditModal customerId={editCustomerId} onClose={() => setEditCustomerId(null)} onSaved={() => loadOrder()} />

      {/* ══════════════════════════════════════════════════════════════════════
          Delete-order confirm — the order number is spelled out so there is no
          ambiguity about which order is being removed. The invoice guard is
          enforced server-side; a 409 surfaces here as a toast.
          ══════════════════════════════════════════════════════════════════════ */}
      <OrderDeleteModal
        open={showDeleteConfirm}
        subject={`ההזמנה ${order.מספר_הזמנה}`}
        completedCount={order.סטטוס_הזמנה === 'הושלמה בהצלחה' ? 1 : 0}
        invoiceCount={(order.חשבוניות?.length ?? 0) > 0 ? 1 : 0}
        loading={deleting}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDeleteOrder}
      />

      {/* ══════════════════════════════════════════════════════════════════════
          Edit Modal
          ══════════════════════════════════════════════════════════════════════ */}
      {showEdit && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 overflow-y-auto py-6 px-4"
          onClick={() => setShowEdit(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-4xl space-y-5 p-6 mb-6"
            style={{ direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold" style={{ color: '#2B1A10' }}>עריכת הזמנה — {order.מספר_הזמנה}</h3>

            {/* ── פרטי הזמנה ── */}
            <section className="rounded-xl border p-4 space-y-4" style={{ borderColor: '#E7D2A6', backgroundColor: '#F8F6F2' }}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wide" style={{ color: '#8B5E34' }}>פרטי הזמנה</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium" style={{ color: '#6B4A2D' }}>סוג הזמנה:</span>
                  <div className="flex gap-1">
                    {(['רגיל', 'סאטמר'] as const).map(t => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setEditForm(f => ({ ...f, סוג_הזמנה: t }))}
                        className="px-3 py-1 text-xs font-medium rounded-full border transition-colors"
                        style={editForm.סוג_הזמנה === t
                          ? { backgroundColor: '#8B5E34', color: '#fff', borderColor: '#8B5E34' }
                          : { backgroundColor: '#fff', color: '#6B4A2D', borderColor: '#DDD0BC' }}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium mb-2" style={{ color: '#6B4A2D' }}>סוג אספקה</label>
                  <DeliveryTypeCards
                    value={editForm.סוג_אספקה}
                    onChange={v => setEditForm(f => ({ ...f, סוג_אספקה: v }))}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: '#2B1A10' }}>
                  <input
                    type="checkbox"
                    checked={editForm.הזמנה_דחופה}
                    onChange={e => setEditForm(f => ({ ...f, הזמנה_דחופה: e.target.checked }))}
                    className="w-4 h-4"
                  />
                  הזמנה דחופה
                </label>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <FieldInput label="תאריך אספקה" type="date" value={editForm.תאריך_אספקה} onChange={v => setEditForm(f => ({ ...f, תאריך_אספקה: v }))} />
                <FieldInput label="שעת אספקה" type="time" value={editForm.שעת_אספקה} onChange={v => setEditForm(f => ({ ...f, שעת_אספקה: v }))} />
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: '#2B1A10' }}>
                <input
                  type="checkbox"
                  checked={editForm.delivery_time_flexible}
                  onChange={e => setEditForm(f => ({ ...f, delivery_time_flexible: e.target.checked }))}
                  className="w-4 h-4"
                />
                גמיש
              </label>

              {editForm.סוג_אספקה === 'משלוח' && (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    {([
                      { key: 'customer', label: 'שליחה ללקוח המזמין' },
                      { key: 'other',    label: 'שליחה למישהו אחר'   },
                    ] as const).map(opt => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setEditRecipientType(opt.key);
                          if (opt.key === 'customer' && order.לקוחות) {
                            setEditForm(f => ({
                              ...f,
                              שם_מקבל: `${order.לקוחות!.שם_פרטי} ${order.לקוחות!.שם_משפחה}`.trim(),
                              טלפון_מקבל: order.לקוחות!.טלפון || '',
                              כתובת_מקבל_ההזמנה: '',
                              עיר: '',
                            }));
                          } else if (opt.key === 'other') {
                            setEditForm(f => ({
                              ...f,
                              שם_מקבל: '',
                              טלפון_מקבל: '',
                              כתובת_מקבל_ההזמנה: '',
                              עיר: '',
                            }));
                          }
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-full border transition-colors"
                        style={editRecipientType === opt.key
                          ? { backgroundColor: '#8B5E34', color: '#fff', borderColor: '#8B5E34' }
                          : { backgroundColor: '#fff', color: '#6B4A2D', borderColor: '#DDD0BC' }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-3 p-3 rounded-lg" style={{ backgroundColor: '#FAF7F0' }}>
                  <FieldInput label="שם מקבל" value={editForm.שם_מקבל} onChange={v => setEditForm(f => ({ ...f, שם_מקבל: v }))} />
                  <FieldInput label="טלפון מקבל" type="tel" value={editForm.טלפון_מקבל} onChange={v => setEditForm(f => ({ ...f, טלפון_מקבל: v }))} />
                  <FieldInput label="כתובת" value={editForm.כתובת_מקבל_ההזמנה} onChange={v => setEditForm(f => ({ ...f, כתובת_מקבל_ההזמנה: v }))} />
                  <FieldInput label="עיר" value={editForm.עיר} onChange={v => setEditForm(f => ({ ...f, עיר: v }))} />
                  <FieldInput label="הוראות משלוח" value={editForm.הוראות_משלוח} onChange={v => setEditForm(f => ({ ...f, הוראות_משלוח: v }))} />
                  <FieldInput label="דמי משלוח (₪)" type="number" value={editForm.דמי_משלוח} onChange={v => setEditForm(f => ({ ...f, דמי_משלוח: v }))} />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: '#6B4A2D' }}>מקור הזמנה</label>
                <select
                  value={editForm.מקור_ההזמנה}
                  onChange={e => setEditForm(f => ({ ...f, מקור_ההזמנה: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                  style={{ borderColor: '#E7D2A6', color: '#2B1A10' }}
                >
                  <option value="">—</option>
                  {['טלפון', 'WhatsApp', 'אינסטגרם', 'פייסבוק', 'אתר', 'הפניה', 'אחר'].map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: '#6B4A2D' }}>ברכה</label>
                <textarea rows={2} value={editForm.ברכה_טקסט}
                  onChange={e => setEditForm(f => ({ ...f, ברכה_טקסט: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none resize-none"
                  style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: '#6B4A2D' }}>הערות להזמנה</label>
                <textarea rows={2} value={editForm.הערות_להזמנה}
                  onChange={e => setEditForm(f => ({ ...f, הערות_להזמנה: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none resize-none"
                  style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: '#6B4A2D' }}>אמצעי תשלום</label>
                  <select
                    value={editForm.אופן_תשלום}
                    onChange={e => setEditForm(f => ({ ...f, אופן_תשלום: e.target.value }))}
                    className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none"
                    style={{ borderColor: '#E7D2A6', color: '#2B1A10' }}
                  >
                    <option value="">—</option>
                    {['מזומן', 'כרטיס אשראי', 'העברה בנקאית', 'bit', 'PayBox', 'PayPal', 'בארטר', 'אחר'].map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
                <FieldSelect label="סטטוס תשלום" value={editForm.סטטוס_תשלום}
                  onChange={v => setEditForm(f => ({ ...f, סטטוס_תשלום: v as EditForm['סטטוס_תשלום'] }))}>
                  {(['ממתין', 'שולם', 'חלקי', 'בוטל'] as const).map(s => <option key={s} value={s}>{s}</option>)}
                </FieldSelect>
                <FieldSelect label="סטטוס הזמנה" value={editForm.סטטוס_הזמנה}
                  onChange={v => setEditForm(f => ({ ...f, סטטוס_הזמנה: v as EditForm['סטטוס_הזמנה'] }))}>
                  {ORDER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </FieldSelect>
              </div>
            </section>

            {/* ── Actions ── */}
            <div className="flex gap-3 justify-end pt-2 border-t" style={{ borderColor: '#E7D2A6' }}>
              <button
                onClick={() => setShowEdit(false)}
                className="px-4 py-2 text-sm rounded-lg border hover:bg-stone-50 transition-colors"
                style={{ borderColor: '#E7D2A6', color: '#6B4A2D' }}
              >
                ביטול
              </button>
              <Button onClick={saveEdit} disabled={saving}>
                {saving ? 'שומר...' : 'שמור שינויים'}
              </Button>
            </div>

          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          Items Edit Modal
          ══════════════════════════════════════════════════════════════════════ */}
      {showEditItems && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 overflow-y-auto py-6 px-4"
          onClick={() => setShowEditItems(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-3xl space-y-5 p-6 mb-6"
            style={{ direction: 'rtl' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold" style={{ color: '#2B1A10' }}>עריכת מוצרים — {order.מספר_הזמנה}</h3>

            {/* ── מוצרים ── */}
            <section className="rounded-xl border p-4 space-y-3" style={{ borderColor: '#E7D2A6', backgroundColor: '#F8F6F2' }}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wide" style={{ color: '#8B5E34' }}>מוצרים</p>
                <button
                  type="button"
                  onClick={addProductItem}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-full border font-medium hover:bg-stone-50 transition-colors"
                  style={{ borderColor: '#8B5E34', color: '#8B5E34' }}
                >
                  ＋ הוסף מוצר
                </button>
              </div>

              {editItems.length === 0 ? (
                <p className="text-xs text-center py-3" style={{ color: '#9B7A5A' }}>
                  אין מוצרים. לחץ &quot;הוסף מוצר&quot; להוספה.
                </p>
              ) : (
                <div className="space-y-2">
                  {editItems.map((item, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-end p-3 rounded-xl" style={{ backgroundColor: '#FAF7F0' }}>
                      <div className="col-span-12">
                        <EditRecipientSelect
                          recipients={orderRecipients}
                          value={item.נמען_id || ''}
                          onChange={v => updateProductItem(idx, 'נמען_id', v)}
                        />
                      </div>
                      <div className="col-span-5">
                        <Combobox
                          label="מוצר"
                          value={item.מוצר_id || ''}
                          onChange={v => updateProductItem(idx, 'מוצר_id', v)}
                          options={(() => {
                            const visible = products
                              .filter(p => p.פעיל && p.סוג_מוצר === 'מוצר רגיל')
                              .filter(p => {
                                // Business-only products require any business customer type
                                // ('עסקי', 'עסקי - קבוע', 'עסקי - כמות'). Strict equality
                                // to 'עסקי' missed the compound types.
                                if (!p.לקוחות_עסקיים_בלבד) return true;
                                const t = order.לקוחות?.סוג_לקוח || '';
                                return t.startsWith('עסקי');
                              });
                            // Surface base-price hint when a name appears more than
                            // once — same disambiguation as the new-order combobox.
                            const nameCounts = visible.reduce<Record<string, number>>((acc, p) => {
                              const k = String(p.שם_מוצר ?? '').trim();
                              acc[k] = (acc[k] || 0) + 1;
                              return acc;
                            }, {});
                            return visible.map(p => {
                              const k = String(p.שם_מוצר ?? '').trim();
                              const isDup = (nameCounts[k] ?? 0) > 1;
                              return {
                                value: p.id,
                                label: p.שם_מוצר,
                                searchText: normalizeSearchText(productSearchText(p.שם_מוצר, p.sku)),
                                hint: [p.sku, isDup ? `₪${(p.מחיר ?? 0).toFixed(2)}` : null].filter(Boolean).join(' · ') || undefined,
                              };
                            });
                          })()}
                          placeholder="בחר מוצר..."
                          searchPlaceholder="חיפוש מוצר..."
                          emptyText="לא נמצאו מוצרים"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>כמות</label>
                        <input type="number" min={1} value={item.כמות}
                          onChange={e => updateProductItem(idx, 'כמות', Number(e.target.value))}
                          className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                          style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>מחיר ₪</label>
                        <input type="number" min={0} step={0.01} value={item.מחיר_ליחידה}
                          onChange={e => updateProductItem(idx, 'מחיר_ליחידה', Number(e.target.value))}
                          className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                          style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>סה״כ</label>
                        <div className="px-2 py-1.5 text-xs rounded-lg text-center font-semibold" style={{ backgroundColor: '#E8DED2', color: '#4A2F1B' }}>
                          ₪{item.סהכ.toFixed(2)}
                        </div>
                      </div>
                      <div className="col-span-1 flex items-end justify-center pb-0.5">
                        <button
                          type="button"
                          onClick={() => removeProductItem(idx)}
                          title="מחק שורה"
                          className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-red-50 transition-colors text-base"
                          style={{ color: '#dc2626' }}
                        >
                          🗑
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ── מארזי פטיפורים ── */}
            <section className="rounded-xl border p-4 space-y-3" style={{ borderColor: '#E7D2A6', backgroundColor: '#F8F6F2' }}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wide" style={{ color: '#8B5E34' }}>מארזי פטיפורים</p>
                <button
                  type="button"
                  onClick={addPackageItem}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-full border font-medium hover:bg-stone-50 transition-colors"
                  style={{ borderColor: '#8B5E34', color: '#8B5E34' }}
                >
                  ＋ הוסף מארז
                </button>
              </div>

              {editPackages.length === 0 ? (
                <p className="text-xs text-center py-3" style={{ color: '#9B7A5A' }}>
                  אין מארזים. לחץ &quot;הוסף מארז&quot; להוספה.
                </p>
              ) : (
                <div className="space-y-4">
                  {editPackages.map((pkg, pkgIdx) => (
                    <div key={pkgIdx} className="p-3 rounded-xl border" style={{ borderColor: '#DDD0BC', backgroundColor: '#FAF7F0' }}>
                      <EditRecipientSelect
                        recipients={orderRecipients}
                        value={pkg.נמען_id || ''}
                        onChange={v => updatePackageItem(pkgIdx, 'נמען_id', v)}
                      />
                      <div className="grid grid-cols-4 gap-3 mb-3">
                        <div className="col-span-2">
                          <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>בחר מארז</label>
                          <select
                            value={pkg._packageId}
                            onChange={e => updatePackageItem(pkgIdx, '_packageId', e.target.value)}
                            className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none"
                            style={{ borderColor: '#E7D2A6', color: '#2B1A10' }}
                          >
                            <option value="">
                              {pkg.גודל_מארז ? `מארז ${pkg.גודל_מארז} יח׳ (קיים)` : 'בחר מארז...'}
                            </option>
                            {packages.filter(p => p.פעיל).map(p => (
                              <option key={p.id} value={p.id}>
                                {p.שם_מארז} — {p.גודל_מארז} יח׳ · ₪{p.מחיר_מארז}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>כמות</label>
                          <input type="number" min={1} value={pkg.כמות}
                            onChange={e => updatePackageItem(pkgIdx, 'כמות', Number(e.target.value))}
                            className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                            style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
                        </div>
                        <div>
                          <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>מחיר ₪</label>
                          <input type="number" min={0} step={0.01} value={pkg.מחיר_ליחידה}
                            onChange={e => updatePackageItem(pkgIdx, 'מחיר_ליחידה', Number(e.target.value))}
                            className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                            style={{ borderColor: '#E7D2A6', color: '#2B1A10' }} />
                        </div>
                      </div>

                      {/* Petit-four selector — capacity-aware */}
                      {(() => {
                        const cap = pkg.גודל_מארז;
                        const info = getCapacityInfo(sumPetitFours(pkg.פטיפורים), cap);
                        const counterStyle = info.state === 'over'
                          ? { backgroundColor: '#FEE2E2', color: '#8A3228', border: '1px solid #FECACA' }
                          : info.state === 'full'
                          ? { backgroundColor: '#DCFCE7', color: '#33623A', border: '1px solid #B7E0C0' }
                          : info.state === 'under'
                          ? { backgroundColor: '#FEF3C7', color: '#7A5820', border: '1px solid #EDCF98' }
                          : { backgroundColor: '#E8DED2', color: '#6B4A2D', border: '1px solid #DDD0BC' };
                        const availableTypes = petitFourTypes.filter(pf =>
                          pf.פעיל && !pkg.פטיפורים.find(x => x.פטיפור_id === pf.id),
                        );
                        return (
                          <div className="border-t pt-3" style={{ borderColor: '#E8DED2' }}>
                            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold" style={{ color: '#4A2F1B' }}>פטיפורים</span>
                                <span
                                  className="text-[11px] font-medium px-2.5 py-1 rounded-full whitespace-nowrap"
                                  style={counterStyle}
                                >
                                  {info.message}
                                </span>
                              </div>
                              <select
                                value=""
                                onChange={e => { if (e.target.value) addPetitFour(pkgIdx, e.target.value); }}
                                disabled={availableTypes.length === 0 || info.state === 'over'}
                                className="text-xs px-3 py-1.5 rounded-full border bg-white transition-colors hover:bg-amber-50 disabled:opacity-40 disabled:cursor-not-allowed"
                                style={{ borderColor: '#C6A77D', color: '#8B5E34' }}
                              >
                                <option value="">＋ הוסף סוג פטיפור</option>
                                {availableTypes.map(pf => (
                                  <option key={pf.id} value={pf.id}>{pf.שם_פטיפור}</option>
                                ))}
                              </select>
                            </div>
                            {pkg.פטיפורים.length === 0 ? (
                              <p className="text-xs text-center py-3" style={{ color: '#9B7A5A' }}>
                                עדיין לא נבחרו סוגי פטיפורים
                              </p>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2" dir="rtl">
                                {pkg.פטיפורים.map((pf, pfIdx) => {
                                  const others = info.selected - (Number(pf.כמות) || 0);
                                  const maxForThis = cap > 0 ? Math.max(1, cap - others) : undefined;
                                  return (
                                    <div
                                      key={pfIdx}
                                      className="group flex items-center gap-2 px-3 py-2 bg-white rounded-xl border transition-all hover:shadow-sm"
                                      style={{ borderColor: '#E7D2A6' }}
                                    >
                                      <span className="flex-1 text-xs font-medium truncate" style={{ color: '#2B1A10' }} title={pf.שם}>
                                        {pf.שם}
                                      </span>
                                      <input
                                        type="number"
                                        value={pf.כמות}
                                        onChange={e => updatePetitFourQty(pkgIdx, pfIdx, Number(e.target.value))}
                                        className="w-14 px-2 py-1 text-xs border rounded-lg text-center focus:outline-none focus:ring-1"
                                        style={{ borderColor: '#DDD0BC', color: '#2B1A10' }}
                                        min={1}
                                        max={maxForThis}
                                        aria-label={`כמות עבור ${pf.שם}`}
                                      />
                                      <button
                                        type="button"
                                        onClick={() => removePetitFour(pkgIdx, pfIdx)}
                                        className="w-6 h-6 rounded-full flex items-center justify-center transition-colors text-base leading-none opacity-50 group-hover:opacity-100 hover:bg-stone-100"
                                        style={{ color: '#9B7A5A' }}
                                        title="הסר"
                                        aria-label={`הסר ${pf.שם}`}
                                      >
                                        ×
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      <div className="flex items-center justify-between mt-3 pt-2 border-t" style={{ borderColor: '#DDD0BC' }}>
                        <span className="text-xs font-semibold" style={{ color: '#2B1A10' }}>
                          סה״כ מארז: ₪{pkg.סהכ.toFixed(2)}
                        </span>
                        <button type="button" onClick={() => removePackageItem(pkgIdx)}
                          className="text-xs text-red-500 hover:underline">הסר מארז</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ── מוצרים ידניים / תוספות תשלום ── */}
            <section className="rounded-xl border p-4 space-y-3" style={{ borderColor: '#E7D2A6', backgroundColor: '#F8F6F2' }}>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide" style={{ color: '#8B5E34' }}>מוצרים ידניים / תוספות תשלום</p>
                  <p className="text-[11px] mt-0.5" style={{ color: '#9B7A5A' }}>פריטים שאינם בקטלוג — דמי ביטול, תוספת משלוח, תוספת דחיפות וכד׳</p>
                </div>
                <button
                  type="button"
                  onClick={addCustomItem}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-full border font-medium hover:bg-stone-50 transition-colors flex-shrink-0"
                  style={{ borderColor: '#8B5E34', color: '#8B5E34' }}
                >
                  ＋ הוסף פריט
                </button>
              </div>

              {editCustomItems.length === 0 ? (
                <p className="text-xs text-center py-3" style={{ color: '#9B7A5A' }}>
                  אין פריטים ידניים. לחץ &quot;הוסף פריט&quot; להוספה.
                </p>
              ) : (
                <div className="space-y-2">
                  {editCustomItems.map((item, idx) => {
                    const isDiscount = item.סוג_שורה === 'הנחה_תשלום';
                    return (
                      <div key={idx} className="p-3 rounded-xl border space-y-2"
                        style={{
                          borderColor: isDiscount ? '#B7E0C0' : '#DDD0BC',
                          backgroundColor: isDiscount ? '#EAF0E7' : '#FAF7F0',
                        }}>
                        <EditRecipientSelect
                          recipients={orderRecipients}
                          value={item.נמען_id || ''}
                          onChange={v => updateCustomItem(idx, 'נמען_id', v)}
                        />
                        <div className="grid grid-cols-12 gap-2 items-end">
                          {/* Type */}
                          <div className="col-span-3">
                            <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>סוג</label>
                            <select
                              value={item.סוג_שורה}
                              onChange={e => updateCustomItem(idx, 'סוג_שורה', e.target.value)}
                              className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none"
                              style={{ borderColor: isDiscount ? '#B7E0C0' : '#E7D2A6', color: '#2B1A10' }}
                            >
                              <option value="תוספת_תשלום">תוספת תשלום ＋</option>
                              <option value="הנחה_תשלום">הנחה / הורדה −</option>
                              <option value="מוצר_ידני">מוצר ידני</option>
                            </select>
                          </div>
                          {/* Name */}
                          <div className="col-span-5">
                            <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>שם הפריט</label>
                            <input
                              type="text"
                              placeholder={isDiscount ? 'לדוג׳ הנחת לקוח קבוע' : 'לדוג׳ דמי ביטול'}
                              value={item.שם_פריט_מותאם}
                              onChange={e => updateCustomItem(idx, 'שם_פריט_מותאם', e.target.value)}
                              className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none"
                              style={{ borderColor: isDiscount ? '#B7E0C0' : '#E7D2A6', color: '#2B1A10' }}
                            />
                          </div>
                          {/* Qty */}
                          <div className="col-span-2">
                            <label className="block text-xs mb-1" style={{ color: '#6B4A2D' }}>כמות</label>
                            <input
                              type="number" min={1} value={item.כמות}
                              onChange={e => updateCustomItem(idx, 'כמות', Number(e.target.value))}
                              className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                              style={{ borderColor: isDiscount ? '#B7E0C0' : '#E7D2A6', color: '#2B1A10' }}
                            />
                          </div>
                          {/* Price — always positive; sign is driven by the type */}
                          <div className="col-span-2">
                            <label className="block text-xs mb-1" style={{ color: isDiscount ? '#15803D' : '#6B4A2D' }}>
                              {isDiscount ? '−₪' : 'מחיר ₪'}
                            </label>
                            <input
                              type="number" min={0} step={0.01} value={item.מחיר_ליחידה}
                              onChange={e => updateCustomItem(idx, 'מחיר_ליחידה', Number(e.target.value))}
                              className="w-full border rounded-lg px-2 py-1.5 text-xs focus:outline-none text-center"
                              style={{ borderColor: isDiscount ? '#B7E0C0' : '#E7D2A6', color: isDiscount ? '#15803D' : '#2B1A10' }}
                            />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <input
                            type="text"
                            placeholder="הערה (אופציונלי)"
                            value={item.הערות_לשורה}
                            onChange={e => updateCustomItem(idx, 'הערות_לשורה', e.target.value)}
                            className="flex-1 border rounded-lg px-2 py-1.5 text-xs focus:outline-none"
                            style={{ borderColor: isDiscount ? '#B7E0C0' : '#E7D2A6', color: '#2B1A10' }}
                          />
                          <span className="text-xs font-semibold flex-shrink-0"
                            style={{ color: isDiscount ? '#15803D' : '#8B5E34' }}>
                            {isDiscount
                              ? `−₪${Math.abs(item.סהכ).toFixed(2)}`
                              : `₪${item.סהכ.toFixed(2)}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeCustomItem(idx)}
                            title="מחק שורה"
                            className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-red-50 transition-colors text-base flex-shrink-0"
                            style={{ color: '#dc2626' }}
                          >
                            🗑
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* ── סיכום כספי ── */}
            <section className="rounded-xl border p-4 space-y-2 text-sm" style={{ borderColor: '#E7D2A6', backgroundColor: '#F8F6F2' }}>
              <p className="text-xs font-bold uppercase tracking-wide mb-3" style={{ color: '#8B5E34' }}>סיכום כספי</p>
              <div className="flex justify-between" style={{ color: '#6B4A2D' }}>
                <span>סכום לפני הנחה:</span>
                <span>₪{editSubtotal.toFixed(2)}</span>
              </div>
              {editDiscount > 0 && (
                <div className="flex justify-between text-red-600">
                  <span>
                    הנחה{orderDiscountType === 'אחוז' ? ` (${orderDiscountVal}%)` : ''}:
                  </span>
                  <span>−₪{editDiscount.toFixed(2)}</span>
                </div>
              )}
              {editDelivery > 0 && (
                <div className="flex justify-between" style={{ color: '#6B4A2D' }}>
                  <span>דמי משלוח:</span>
                  <span>₪{editDelivery.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold pt-2 border-t text-base" style={{ borderColor: '#E7D2A6' }}>
                <span style={{ color: '#2B1A10' }}>סה״כ לתשלום:</span>
                <span style={{ color: '#8B5E34' }}>₪{editTotal.toFixed(2)}</span>
              </div>
            </section>

            {/* ── Actions ── */}
            <div className="flex gap-3 justify-end pt-2 border-t" style={{ borderColor: '#E7D2A6' }}>
              <button
                onClick={() => setShowEditItems(false)}
                className="px-4 py-2 text-sm rounded-lg border hover:bg-stone-50 transition-colors"
                style={{ borderColor: '#E7D2A6', color: '#6B4A2D' }}
              >
                ביטול
              </button>
              <Button onClick={saveItems} disabled={saving}>
                {saving ? 'שומר...' : 'שמור מוצרים'}
              </Button>
            </div>

          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          Add-task modal — quick task creation linked to this order
          ══════════════════════════════════════════════════════════════════════ */}
      {showAddTaskModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
          onClick={e => { if (e.target === e.currentTarget) setShowAddTaskModal(false); }}
        >
          <div
            className="w-full max-w-sm rounded-2xl shadow-2xl p-5 space-y-3"
            style={{ backgroundColor: '#F8F6F2', border: '1px solid #EDD9B4', direction: 'rtl' }}
          >
            <h3 className="text-[14px] font-bold" style={{ color: '#2B1A10' }}>הוסף משימה להזמנה</h3>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>שם משימה *</label>
              <input
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', backgroundColor: '#F8F6F2', color: '#2B1A10' }}
                placeholder="לדוג׳ הכנת מארז פטיפורים"
                value={newTaskTitle}
                onChange={e => setNewTaskTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>עובד</label>
              <select
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', backgroundColor: '#F8F6F2', color: '#2B1A10' }}
                value={newTaskEmpId}
                onChange={e => setNewTaskEmpId(e.target.value)}
              >
                <option value="">ללא עובד</option>
                {taskEmployees.map(e => <option key={e.id} value={e.id}>{e.שם_עובד}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>תאריך יעד</label>
                <input
                  type="date"
                  className="w-full rounded-lg border px-3 py-2 text-[13px]"
                  style={{ borderColor: '#EDD9B4', backgroundColor: '#F8F6F2', color: '#2B1A10' }}
                  value={newTaskDate}
                  onChange={e => setNewTaskDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>שעה</label>
                <input
                  type="time"
                  className="w-full rounded-lg border px-3 py-2 text-[13px]"
                  style={{ borderColor: '#EDD9B4', backgroundColor: '#F8F6F2', color: '#2B1A10' }}
                  value={newTaskTime}
                  onChange={e => setNewTaskTime(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>עדיפות</label>
              <select
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', backgroundColor: '#F8F6F2', color: '#2B1A10' }}
                value={newTaskPriority}
                onChange={e => setNewTaskPriority(e.target.value as 'רגיל' | 'דחוף')}
              >
                <option value="רגיל">רגיל</option>
                <option value="דחוף">דחוף</option>
              </select>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={handleAddOrderTask}
                disabled={savingOrderTask || !newTaskTitle.trim()}
                className="flex-1 rounded-xl py-2.5 text-[13px] font-semibold text-white"
                style={{ background: (savingOrderTask || !newTaskTitle.trim()) ? '#C5A882' : 'linear-gradient(135deg,#7A4820,#8B5E34)', cursor: (savingOrderTask || !newTaskTitle.trim()) ? 'not-allowed' : 'pointer' }}
              >
                {savingOrderTask ? 'שומר...' : 'שמור'}
              </button>
              <button
                onClick={() => setShowAddTaskModal(false)}
                className="rounded-xl px-4 py-2.5 text-[13px] font-semibold"
                style={{ backgroundColor: '#F0EAE0', color: '#7A4820', border: '1px solid #EDD9B4' }}
              >
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          Manual-Morning marking modal — opened by "סמן שהופקה ידנית במורנינג"
          ══════════════════════════════════════════════════════════════════════ */}
      {showManualMorningModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
          onClick={e => { if (e.target === e.currentTarget) setShowManualMorningModal(false); }}
        >
          <div
            className="w-full max-w-md rounded-2xl shadow-2xl p-6 space-y-4"
            style={{ backgroundColor: '#F8F6F2', border: '1px solid #EDD9B4' }}
            dir="rtl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-bold" style={{ color: '#2B1A10' }}>
                סמן הופקה ידנית במורנינג
              </h2>
              <button
                onClick={() => setShowManualMorningModal(false)}
                className="text-xl leading-none"
                style={{ color: '#8A7664' }}
                aria-label="סגור"
              >×</button>
            </div>
            <p className="text-[12px]" style={{ color: '#8A7664' }}>
              ההזמנה תסומן כטופלה — החשבונית/קבלה הופקה ישירות במורנינג, לא דרך המערכת.
            </p>

            {/* Document type */}
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>
                סוג מסמך *
              </label>
              <select
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', color: '#2B1A10', backgroundColor: '#F8F6F2' }}
                value={manualDocType}
                onChange={e => setManualDocType(e.target.value)}
              >
                <option value="invoice_receipt">חשבונית מס קבלה</option>
                <option value="receipt">קבלה</option>
                <option value="tax_invoice">חשבונית מס</option>
              </select>
            </div>

            {/* Document number (optional) */}
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>
                מספר מסמך (אופציונלי)
              </label>
              <input
                type="text"
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', color: '#2B1A10', backgroundColor: '#F8F6F2' }}
                placeholder="לדוג׳ 1234"
                value={manualDocNumber}
                onChange={e => setManualDocNumber(e.target.value)}
              />
            </div>

            {/* Document link (optional) */}
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>
                קישור למסמך (אופציונלי)
              </label>
              <input
                type="url"
                className="w-full rounded-lg border px-3 py-2 text-[13px]"
                style={{ borderColor: '#EDD9B4', color: '#2B1A10', backgroundColor: '#F8F6F2' }}
                placeholder="https://..."
                value={manualDocLink}
                onChange={e => setManualDocLink(e.target.value)}
                dir="ltr"
              />
            </div>

            {/* Note (optional) */}
            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: '#7A4820' }}>
                הערה (אופציונלי)
              </label>
              <textarea
                className="w-full rounded-lg border px-3 py-2 text-[13px] resize-none"
                style={{ borderColor: '#EDD9B4', color: '#2B1A10', backgroundColor: '#F8F6F2' }}
                rows={2}
                placeholder="הערה חופשית..."
                value={manualDocNote}
                onChange={e => setManualDocNote(e.target.value)}
              />
            </div>

            {/* Buttons */}
            <div className="flex gap-2 pt-1">
              <button
                onClick={handleMarkManualMorning}
                disabled={savingManualDoc}
                className="flex-1 rounded-xl py-2.5 text-[13px] font-semibold"
                style={{
                  background: savingManualDoc ? '#C5A882' : 'linear-gradient(135deg,#7A4820,#8B5E34)',
                  color: '#fff',
                  cursor: savingManualDoc ? 'not-allowed' : 'pointer',
                }}
              >
                {savingManualDoc ? 'שומר...' : 'שמור סימון'}
              </button>
              <button
                onClick={() => setShowManualMorningModal(false)}
                className="rounded-xl px-5 py-2.5 text-[13px] font-semibold"
                style={{ backgroundColor: '#F0EAE0', color: '#7A4820', border: '1px solid #EDD9B4' }}
              >
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          Invoice preview modal — opens for all three document types.
          Shows customer, items, VAT breakdown, and (for receipt types)
          a payment-method picker. Issuance only fires on "אישור והנפקה".
          ══════════════════════════════════════════════════════════════════════ */}
      {previewDocType && (
        <InvoicePreviewModal
          order={order}
          documentType={previewDocType}
          loading={issuingDoc}
          onClose={() => setPreviewDocType(null)}
          onIssue={async (paymentMethod, force, invoiceNotes, receiptName, clientTaxId, generalItem, vatExempt) => {
            const ok = await issueDocument(previewDocType, paymentMethod, force, invoiceNotes, receiptName, clientTaxId, generalItem, vatExempt);
            if (ok) setPreviewDocType(null);
          }}
        />
      )}
    </div>
  );
}
