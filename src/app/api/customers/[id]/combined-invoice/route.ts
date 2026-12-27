export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// "חשבונית מרוכזת" — one Morning tax invoice (305) for several orders.
//
// POST { orderIds, preview: true }                 → the lines and totals only
// POST { orderIds, expectedTotal, notes? }         → issues the document
//
// Separate from the create-morning-invoice Edge Function (single orders),
// which stays untouched. Amounts always come from the database;
// `expectedTotal` is only compared, so an order edited after the preview
// stops the issuance. Each order gets its own חשבוניות row — same number and
// link, its own part of the amount — so every screen that asks "does this
// order have an invoice" keeps working and sums are not counted twice.
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbStepErrorResponse, serverErrorResponse } from '@/lib/api-error';
import { isServiceEnabled, logServiceRun, SERVICE_DISABLED_MESSAGE } from '@/lib/system-services';
import { logActivity, userActor } from '@/lib/activity-log';
import { isUuid, loadCustomerOrders, orderIdsSchema } from '@/lib/customer-orders-server';
import { buildCombinedInvoice, isTaxDocument, MAX_COMBINED_ORDERS } from '@/lib/combined-invoice';
import { getMorningToken } from '@/lib/morning-pdf';

const ROUTE = 'customers/combined-invoice';
const MORNING_DOCUMENTS_URL = 'https://api.greeninvoice.co.il/api/v1/documents';

const bodySchema = z.object({
  orderIds: orderIdsSchema(MAX_COMBINED_ORDERS),
  preview: z.boolean().optional(),
  expectedTotal: z.number().finite().positive().optional(),
  notes: z.string().max(1000, 'ההערה ארוכה מדי').optional(),
});

interface CustomerRow {
  שם_פרטי: string | null; שם_משפחה: string | null; אימייל: string | null; טלפון: string | null;
  סוג_לקוח: string | null; מספר_זהות: string | null; פטור_ממעמ: boolean | null;
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const { id: customerId } = await props.params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!isUuid(customerId) || !parsed.success) {
    return NextResponse.json({ error: parsed.error?.errors[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { orderIds, preview, expectedTotal } = parsed.data;
  const notes = parsed.data.notes?.trim() || '';
  const supabase = createAdminClient();

  try {
    const { data: customerData, error: custErr } = await supabase
      .from('לקוחות')
      .select('שם_פרטי, שם_משפחה, אימייל, טלפון, סוג_לקוח, מספר_זהות, פטור_ממעמ')
      .eq('id', customerId)
      .maybeSingle();
    if (custErr) return dbStepErrorResponse(custErr, ROUTE, 'טעינת הלקוח נכשלה');
    if (!customerData) return NextResponse.json({ error: 'לקוח לא נמצא' }, { status: 404 });
    const customer = customerData as unknown as CustomerRow;

    const { orders, error: ordErr } = await loadCustomerOrders(supabase, customerId, orderIds);
    if (ordErr) return dbStepErrorResponse(ordErr, ROUTE, 'טעינת ההזמנות נכשלה');
    if (orders.length !== orderIds.length) {
      return NextResponse.json({ error: 'חלק מההזמנות לא נמצאו אצל הלקוח. יש לרענן את הדף ולנסות שוב.' }, { status: 404 });
    }

    const { data: docs, error: docErr } = await supabase
      .from('חשבוניות').select('הזמנה_id, סוג_מסמך').in('הזמנה_id', orderIds);
    if (docErr) return dbStepErrorResponse(docErr, ROUTE, 'בדיקת החשבוניות הקיימות נכשלה');
    const invoiced = new Set(((docs ?? []) as unknown as { הזמנה_id: string; סוג_מסמך: string | null }[])
      .filter(d => isTaxDocument(d.סוג_מסמך)).map(d => d.הזמנה_id));
    if (invoiced.size > 0) {
      const numbers = orders.filter(o => invoiced.has(o.id)).map(o => o.מספר_הזמנה).join(', ');
      return NextResponse.json({ error: `כבר הופקה חשבונית להזמנות: ${numbers}. יש להסיר אותן מהבחירה.` }, { status: 409 });
    }

    const built = buildCombinedInvoice(orders, customer);
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });
    const { invoice } = built;

    if (preview) {
      const { lines, linesTotal, vat, total, vatType } = invoice;
      return NextResponse.json({ lines, linesTotal, vat, total, vatType });
    }
    if (expectedTotal === undefined || Math.round(expectedTotal * 100) !== Math.round(invoice.total * 100)) {
      return NextResponse.json({ error: 'ההזמנות השתנו מאז התצוגה המקדימה. יש לפתוח אותה שוב ולבדוק את הסכום.' }, { status: 409 });
    }

    if (!(await isServiceEnabled(supabase, 'morning_documents'))) {
      await logServiceRun(supabase, {
        serviceKey: 'morning_documents', action: 'issue_combined_tax_invoice', status: 'disabled',
        relatedType: 'customer', relatedId: customerId, message: 'document NOT issued — service disabled in control center',
      });
      return NextResponse.json({ error: SERVICE_DISABLED_MESSAGE }, { status: 503 });
    }

    const numbers = orders.map(o => o.מספר_הזמנה).filter(Boolean);
    const payload = {
      description: `חשבונית מרוכזת — ${orders.length} הזמנות`,
      type: 305,
      date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }),
      lang: 'he',
      currency: 'ILS',
      vatType: invoice.vatType === 2 ? 1 : 0,
      client: {
        name: `${customer.שם_פרטי ?? ''} ${customer.שם_משפחה ?? ''}`.trim(),
        ...(customer.אימייל ? { emails: [customer.אימייל] } : {}),
        ...(customer.טלפון ? { phone: customer.טלפון } : {}),
        ...(customer.מספר_זהות?.trim() ? { taxId: customer.מספר_זהות.trim() } : {}),
      },
      income: invoice.lines,
      ...(notes ? { remarks: notes } : {}),
    };

    let token: string;
    try {
      token = await getMorningToken();
    } catch (err) {
      console.error(`[${ROUTE}] Morning login failed`, { message: err instanceof Error ? err.message : String(err) });
      return NextResponse.json({ error: 'ההתחברות למורנינג נכשלה. החשבונית לא הופקה.' }, { status: 502 });
    }

    const logFailure = (reason: string) => logActivity({
      actor: userActor(auth), module: 'finance', action: 'financial_document_failed', status: 'failed',
      entityType: 'customer', entityId: customerId, title: 'הפקת חשבונית מרוכזת נכשלה',
      errorMessage: reason, serviceKey: 'morning_documents', metadata: { order_ids: orderIds }, request: req,
    });

    let res: Response;
    let doc: { id?: string; number?: string | number; errorCode?: number; errorMessage?: string } | null;
    try {
      res = await fetch(MORNING_DOCUMENTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(40_000),
      });
      doc = await res.json().catch(() => null);
    } catch (err) {
      // No answer — the document may or may not exist, so never invite a blind retry.
      console.error(`[${ROUTE}] no answer from Morning`, { message: err instanceof Error ? err.message : String(err) });
      await logFailure('no_response');
      return NextResponse.json({ error: 'לא התקבלה תשובה ממורנינג. ייתכן שהחשבונית הופקה — יש לבדוק במורנינג לפני ניסיון נוסף.' }, { status: 502 });
    }
    if (!res.ok) {
      console.error(`[${ROUTE}] Morning refused`, { status: res.status, code: doc?.errorCode ?? null, message: doc?.errorMessage ?? null });
      await logFailure(`morning_${res.status}_${doc?.errorCode ?? 'unknown'}`);
      return NextResponse.json({ error: `מורנינג לא אישר את החשבונית${doc?.errorMessage ? `: ${doc.errorMessage}` : ''}. החשבונית לא הופקה.` }, { status: 502 });
    }

    // From here on the tax document exists in Morning, whatever happens next.
    const invoiceNumber = String(doc?.number ?? doc?.id ?? '');
    const rows = invoice.shares.map(s => ({
      הזמנה_id: s.orderId,
      לקוח_id: customerId,
      מספר_חשבונית: invoiceNumber,
      קישור_חשבונית: doc?.id ? `https://app.greeninvoice.co.il/ext/d/${doc.id}` : null,
      סכום: s.amount,
      סטטוס: 'הופקה',
      סוג_מסמך: 'tax_invoice',
      הערה: `חשבונית מרוכזת ל-${orders.length} הזמנות, סה״כ ${invoice.total.toFixed(2)} ₪`,
      נוצר_על_ידי: auth.email,
    }));
    let { error: saveErr } = await supabase.from('חשבוניות').insert(rows);
    if (saveErr) ({ error: saveErr } = await supabase.from('חשבוניות').insert(rows));

    await logActivity({
      actor: userActor(auth), module: 'finance', action: 'financial_document_created',
      status: saveErr ? 'failed' : 'success',
      entityType: 'customer', entityId: customerId, entityLabel: invoiceNumber ? `#${invoiceNumber}` : null,
      title: saveErr ? 'חשבונית מרוכזת הופקה במורנינג אך לא נרשמה במערכת' : 'הופקה חשבונית מרוכזת',
      description: `הזמנות: ${numbers.join(', ')}`,
      errorMessage: saveErr?.code ?? null, serviceKey: 'morning_documents',
      metadata: { order_ids: orderIds, invoice_number: invoiceNumber, total: invoice.total }, request: req,
    });
    if (saveErr) {
      console.error(`[${ROUTE}] issued but not saved`, { invoiceNumber, code: saveErr.code });
      return NextResponse.json({
        error: `החשבונית הופקה במורנינג (מספר ${invoiceNumber}) אבל לא נרשמה במערכת. אין להפיק אותה שוב — יש לפנות לתמיכה.`,
      }, { status: 500 });
    }
    return NextResponse.json({ ok: true, invoiceNumber, total: invoice.total, orderId: invoice.shares[0].orderId });
  } catch (err) {
    return serverErrorResponse(err, ROUTE);
  }
}
