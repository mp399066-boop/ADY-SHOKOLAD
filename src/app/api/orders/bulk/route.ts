import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { restoreOrderInventory } from '@/lib/inventory-deduct';
import { dbStepErrorResponse, serverErrorResponse } from '@/lib/api-error';
import { deleteOrder } from '@/lib/order-delete';
import { isTaxDocument } from '@/lib/combined-invoice';
import { logActivity, userActor } from '@/lib/activity-log';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 500;

const manualInvoiceSchema = z.object({
  documentType: z.enum(['tax_invoice', 'invoice_receipt', 'receipt'], { message: 'יש לבחור סוג מסמך' }),
  documentNumber: z.string().trim().max(50, 'מספר המסמך ארוך מדי').optional(),
});

export async function POST(req: NextRequest) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  try {
    const body = (await req.json().catch(() => ({}))) as { action?: unknown; ids?: unknown; value?: unknown };
    const { action, ids, value } = body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'נדרשות רשומות לפעולה' }, { status: 400 });
    }
    if (ids.length > MAX_IDS || !ids.every(id => typeof id === 'string' && UUID_RE.test(id))) {
      return NextResponse.json({ error: 'רשימת הזמנות לא תקינה' }, { status: 400 });
    }
    if (value !== undefined && typeof value !== 'string') {
      return NextResponse.json({ error: 'ערך לא תקין' }, { status: 400 });
    }

    const supabase = createAdminClient();

    if (action === 'delete') {
      const raw = body as { restoreCompleted?: unknown; invoiceCancelled?: unknown };
      const opts = { restoreCompleted: raw.restoreCompleted === true, invoiceCancelled: raw.invoiceCancelled === true };
      let succeeded = 0;
      let failed = 0;
      const blockedIds: string[] = [];
      for (const id of ids as string[]) {
        const r = await deleteOrder(supabase, id, opts, auth, req);
        if (r.ok) succeeded++;
        else if (r.reason === 'has_invoice') blockedIds.push(id);
        else failed++;
      }
      console.log(`[bulk-orders] delete — succeeded: ${succeeded}, failed: ${failed}, waiting for invoice mark: ${blockedIds.length}`);
      return NextResponse.json({ succeeded, failed, blocked: blockedIds.length, blockedIds });
    }

    if (action === 'update_status') {
      if (!value) return NextResponse.json({ error: 'חסר ערך סטטוס' }, { status: 400 });

      // Pre-state snapshot so we can detect first-time transitions into
      // בוטלה (the trigger for inventory restore). Cheap one query.
      const { data: pre } = await supabase
        .from('הזמנות')
        .select('id, סטטוס_הזמנה, סוג_הזמנה')
        .in('id', ids);
      type PreRow = { id: string; סטטוס_הזמנה: string | null; סוג_הזמנה: string | null };
      const preById = new Map<string, PreRow>(((pre ?? []) as PreRow[]).map(r => [r.id, r]));

      const patch: Record<string, unknown> = {
        סטטוס_הזמנה: value,
        תאריך_עדכון: new Date().toISOString(),
      };
      if (value === 'הושלמה בהצלחה') patch.ארכיון = true;

      const { error } = await supabase.from('הזמנות').update(patch).in('id', ids);
      if (error) {
        console.warn('[bulk-orders] update_status failed:', error.message);
        return NextResponse.json({ succeeded: 0, failed: ids.length });
      }
      console.log(`[bulk-orders] update_status → ${value} for ${ids.length} orders`);

      // ── Inventory restore on bulk-cancel ────────────────────────────────
      // Mirrors PATCH /api/orders/[id]: if status just crossed into בוטלה
      // and the order isn't סאטמר (those never deducted), call
      // restoreOrderInventory per affected order. Idempotent via the
      // net-ledger guard — orders that were never deducted are a no-op.
      let restored = 0;
      if (value === 'בוטלה') {
        const toRestore = ids.filter(id => {
          const prev = preById.get(id);
          return prev && prev.סטטוס_הזמנה !== 'בוטלה' && prev.סוג_הזמנה !== 'סאטמר';
        });
        for (const orderId of toRestore) {
          try {
            const result = await restoreOrderInventory(supabase, orderId);
            if (result.restored) restored++;
            else console.log('[bulk-orders] restore skipped — reason:', result.reason, '| order:', orderId);
          } catch (err) {
            console.error('[bulk-orders] restoreOrderInventory threw for', orderId, ':', err instanceof Error ? err.message : err);
          }
        }
        console.log(`[bulk-orders] update_status → בוטלה | restored inventory for ${restored} orders`);
      }

      return NextResponse.json({ succeeded: ids.length, failed: 0, restored });
    }

    if (action === 'update_payment_status') {
      if (!value) return NextResponse.json({ error: 'חסר ערך סטטוס תשלום' }, { status: 400 });

      // NEW POLICY (May 2026): payment-status changes have NO inventory
      // side effect. Stock deduction happens at order creation/finalization
      // (handled in create-full / finalize-draft / webhook). Marking an
      // order paid is now just a column update — receipts and invoices
      // continue to flow from the order-detail flow.
      const { error } = await supabase
        .from('הזמנות')
        .update({ סטטוס_תשלום: value, תאריך_עדכון: new Date().toISOString() })
        .in('id', ids);
      if (error) {
        console.warn('[bulk-orders] update_payment_status failed:', error.message);
        return NextResponse.json({ succeeded: 0, failed: ids.length });
      }
      console.log(`[bulk-orders] update_payment_status → ${value} for ${ids.length} orders (no inventory action)`);
      return NextResponse.json({ succeeded: ids.length, failed: 0 });
    }

    // Pre-check for bulk "tax invoice" issuance. Read-only: it only sorts the
    // selected orders into those that can get a tax invoice and those that
    // must be skipped. The documents themselves are issued one by one through
    // POST /api/orders/[id]/create-document — the same path as the order page.
    if (action === 'invoice_check') {
      const { data: rows, error: ordErr } = await supabase
        .from('הזמנות')
        .select('id, מספר_הזמנה, סטטוס_הזמנה, סך_הכל_לתשלום, לקוחות(שם_פרטי, שם_משפחה)')
        .in('id', ids);
      if (ordErr) {
        console.warn('[bulk-orders] invoice_check orders failed:', ordErr.code);
        return NextResponse.json({ error: 'שגיאה בבדיקת ההזמנות' }, { status: 500 });
      }
      const { data: docs, error: docErr } = await supabase
        .from('חשבוניות')
        .select('הזמנה_id, סוג_מסמך')
        .in('הזמנה_id', ids);
      if (docErr) {
        console.warn('[bulk-orders] invoice_check documents failed:', docErr.code);
        return NextResponse.json({ error: 'שגיאה בבדיקת החשבוניות' }, { status: 500 });
      }
      // Any document other than a plain receipt already counts as a tax
      // document for the order (tax_invoice, invoice_receipt, legacy or
      // manual rows) — issuing another one would duplicate it.
      const hasTaxDoc = new Set(
        ((docs ?? []) as { הזמנה_id: string; סוג_מסמך: string | null }[])
          .filter(d => d.סוג_מסמך !== 'receipt')
          .map(d => d.הזמנה_id),
      );
      type Row = {
        id: string; מספר_הזמנה: string | null; סטטוס_הזמנה: string | null; סך_הכל_לתשלום: number | null;
        לקוחות: { שם_פרטי: string | null; שם_משפחה: string | null } | null;
      };
      const eligible: { id: string; number: string; customer: string; total: number }[] = [];
      const skipped: { id: string; number: string; customer: string; reason: string }[] = [];
      for (const r of (rows ?? []) as unknown as Row[]) {
        const number = String(r.מספר_הזמנה ?? '').trim();
        const customer = [r.לקוחות?.שם_פרטי, r.לקוחות?.שם_משפחה].filter(Boolean).join(' ').trim();
        const total = Number(r.סך_הכל_לתשלום) || 0;
        let reason = '';
        if (hasTaxDoc.has(r.id)) reason = 'כבר הופקה חשבונית';
        else if (r.סטטוס_הזמנה === 'טיוטה') reason = 'טיוטה';
        else if (r.סטטוס_הזמנה === 'בוטלה') reason = 'הזמנה בוטלה';
        else if (total <= 0) reason = 'אין סכום לתשלום';
        if (reason) skipped.push({ id: r.id, number, customer, reason });
        else eligible.push({ id: r.id, number, customer, total });
      }
      console.log(`[bulk-orders] invoice_check — eligible: ${eligible.length}, skipped: ${skipped.length}`);
      return NextResponse.json({ eligible, skipped });
    }

    // "Already issued in Morning" for several orders at once. Only records the
    // document here (same row as the order page's manual mark) — nothing is
    // sent to Morning. Orders that already have such a document are skipped,
    // so running it twice never creates a second row.
    if (action === 'mark_manual_invoice') {
      const parsed = manualInvoiceSchema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
      const { documentType, documentNumber } = parsed.data;
      const orderIds = Array.from(new Set(ids as string[]));

      const { data: rows, error: ordErr } = await supabase
        .from('הזמנות').select('id, מספר_הזמנה, לקוח_id, סטטוס_הזמנה').in('id', orderIds);
      if (ordErr) return dbStepErrorResponse(ordErr, 'orders/bulk', 'טעינת ההזמנות נכשלה');
      const { data: docs, error: docErr } = await supabase
        .from('חשבוניות').select('הזמנה_id, סוג_מסמך').in('הזמנה_id', orderIds);
      if (docErr) return dbStepErrorResponse(docErr, 'orders/bulk', 'בדיקת החשבוניות הקיימות נכשלה');

      const wantsTax = isTaxDocument(documentType);
      const already = new Set(((docs ?? []) as unknown as { הזמנה_id: string; סוג_מסמך: string | null }[])
        .filter(d => isTaxDocument(d.סוג_מסמך) === wantsTax)
        .map(d => d.הזמנה_id));

      type OrderRow = { id: string; מספר_הזמנה: string | null; לקוח_id: string | null; סטטוס_הזמנה: string | null };
      const toMark: OrderRow[] = [];
      const skipped: { number: string; reason: string }[] = [];
      for (const o of (rows ?? []) as unknown as OrderRow[]) {
        const number = String(o.מספר_הזמנה ?? '').trim();
        if (already.has(o.id)) skipped.push({ number, reason: wantsTax ? 'כבר רשומה חשבונית' : 'כבר רשומה קבלה' });
        else if (o.סטטוס_הזמנה === 'טיוטה') skipped.push({ number, reason: 'טיוטה' });
        else if (o.סטטוס_הזמנה === 'בוטלה') skipped.push({ number, reason: 'הזמנה בוטלה' });
        else toMark.push(o);
      }

      if (toMark.length > 0) {
        const { error: insErr } = await supabase.from('חשבוניות').insert(toMark.map(o => ({
          הזמנה_id: o.id,
          לקוח_id: o.לקוח_id,
          מספר_חשבונית: documentNumber ?? '',
          קישור_חשבונית: null,
          סכום: 0,
          סוג_מסמך: documentType,
          מקור: 'manual_morning',
          סטטוס: 'issued_manually',
          נוצר_על_ידי: auth.email ?? null,
        })));
        if (insErr) return dbStepErrorResponse(insErr, 'orders/bulk', 'סימון החשבוניות נכשל');
        await logActivity({
          actor: userActor(auth), module: 'finance', action: 'manual_documents_marked', status: 'success',
          entityType: 'order', title: `סומן שהופק מסמך במורנינג ל-${toMark.length} הזמנות`,
          description: `הזמנות: ${toMark.map(o => o.מספר_הזמנה).filter(Boolean).join(', ')}`,
          metadata: { order_ids: toMark.map(o => o.id), document_type: documentType }, request: req,
        });
      }
      return NextResponse.json({ marked: toMark.length, skipped });
    }

    return NextResponse.json({ error: 'פעולה לא נתמכת' }, { status: 400 });
  } catch (err) {
    console.error('[bulk-orders] error:', err);
    return serverErrorResponse(err, 'orders/bulk');
  }
}
