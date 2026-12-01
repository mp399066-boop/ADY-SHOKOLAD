export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { logActivity, userActor } from '@/lib/activity-log';
import { fetchOrderRecipients } from '@/lib/order-recipients';
import {
  buildCourierMultiStopWhatsAppMessage,
  type CourierItem,
  type CourierStop,
} from '@/lib/courier-notification';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Builds the WhatsApp link for a courier on a multi-recipient order.
//
//   { courier_id }   → one message with EVERY open stop of this order that is
//                      assigned to that courier (all addresses in one go).
//   { delivery_id }  → one stop only, sent to the courier assigned to it.
//
// The courier, the stops and their details are all read server-side — the
// client only names which courier/stop. Returns a wa.me URL; nothing is sent
// automatically (the operator presses send in WhatsApp). Missing delivery
// tokens are generated so every stop has its own "mark delivered" link.
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'מזהה לא תקין' }, { status: 400 });

  const body = (await req.json().catch(() => null)) as { courier_id?: unknown; delivery_id?: unknown } | null;
  const courierIdIn = typeof body?.courier_id === 'string' ? body.courier_id.trim() : '';
  const deliveryIdIn = typeof body?.delivery_id === 'string' ? body.delivery_id.trim() : '';
  if (!courierIdIn && !deliveryIdIn) {
    return NextResponse.json({ error: 'יש לבחור שליח או משלוח' }, { status: 400 });
  }
  if ((courierIdIn && !UUID.test(courierIdIn)) || (deliveryIdIn && !UUID.test(deliveryIdIn))) {
    return NextResponse.json({ error: 'מזהה לא תקין' }, { status: 400 });
  }

  const supabase = createAdminClient();

  const { data: order, error: orderErr } = await supabase
    .from('הזמנות')
    .select('id, מספר_הזמנה')
    .eq('id', params.id)
    .maybeSingle();
  if (orderErr) return dbErrorResponse(orderErr, 'orders/[id]/courier-message load order');
  if (!order) return NextResponse.json({ error: 'ההזמנה לא נמצאה' }, { status: 404 });

  const { data: deliveriesRaw, error: delErr } = await supabase
    .from('משלוחים')
    .select('id, delivery_token, courier_id, נמען_id, סטטוס_משלוח, כתובת, עיר, תאריך_משלוח, שעת_משלוח, הוראות_משלוח')
    .eq('הזמנה_id', params.id);
  if (delErr) return dbErrorResponse(delErr, 'orders/[id]/courier-message load deliveries');

  type DeliveryRow = {
    id: string; delivery_token: string | null; courier_id: string | null; נמען_id: string | null;
    סטטוס_משלוח: string | null; כתובת: string | null; עיר: string | null;
    תאריך_משלוח: string | null; שעת_משלוח: string | null; הוראות_משלוח: string | null;
  };
  const deliveries = (deliveriesRaw || []) as DeliveryRow[];

  let stops: DeliveryRow[];
  if (deliveryIdIn) {
    stops = deliveries.filter(d => d.id === deliveryIdIn);
    if (stops.length === 0) return NextResponse.json({ error: 'המשלוח לא נמצא בהזמנה הזו' }, { status: 404 });
  } else {
    // Delivered stops are done — don't send the courier there again.
    stops = deliveries.filter(d => d.courier_id === courierIdIn && d.סטטוס_משלוח !== 'נמסר');
    if (stops.length === 0) {
      return NextResponse.json({ error: 'אין משלוחים פתוחים בהזמנה הזו שמשובצים לשליח הזה' }, { status: 400 });
    }
  }

  const courierId = deliveryIdIn ? stops[0].courier_id : courierIdIn;
  if (!courierId) return NextResponse.json({ error: 'לא שובץ שליח למשלוח הזה' }, { status: 400 });

  const { data: courier, error: courierErr } = await supabase
    .from('שליחים')
    .select('id, שם_שליח, טלפון_שליח')
    .eq('id', courierId)
    .maybeSingle();
  if (courierErr) return dbErrorResponse(courierErr, 'orders/[id]/courier-message load courier');
  if (!courier) return NextResponse.json({ error: 'שליח לא נמצא' }, { status: 404 });
  const phoneDigits = String(courier.טלפון_שליח || '').replace(/\D/g, '');
  if (!phoneDigits) return NextResponse.json({ error: 'אין מספר טלפון לשליח' }, { status: 400 });

  // Recipients in the order the operator entered them; stops follow that order.
  const recipients = await fetchOrderRecipients(supabase, params.id);
  const recipientById = new Map(recipients.map(r => [r.id, r]));
  const position = new Map(recipients.map((r, i) => [r.id, i]));
  stops.sort((a, b) => (position.get(a.נמען_id ?? '') ?? 0) - (position.get(b.נמען_id ?? '') ?? 0));

  // Items per recipient — best-effort; a failure only drops the items lines.
  const itemsByRecipient = new Map<string, CourierItem[]>();
  if (recipients.length > 0) {
    const { data: itemsData, error: itemsErr } = await supabase
      .from('מוצרים_בהזמנה')
      .select('נמען_id, סוג_שורה, גודל_מארז, כמות, שם_פריט_מותאם, מוצרים_למכירה(שם_מוצר)')
      .eq('הזמנה_id', params.id)
      .order('סדר_תצוגה', { ascending: true });
    if (itemsErr) {
      console.warn('[courier-message] items fetch failed (continuing) — order:', params.id, '| code:', itemsErr.code);
    }
    type ItemRow = {
      נמען_id: string | null; סוג_שורה: string | null; גודל_מארז: number | null; כמות: number | null;
      שם_פריט_מותאם: string | null; מוצרים_למכירה?: { שם_מוצר?: string | null } | null;
    };
    for (const it of (itemsData || []) as unknown as ItemRow[]) {
      if (!it.נמען_id) continue;
      // Payment adjustments are not something the courier carries.
      if (it.סוג_שורה === 'תוספת_תשלום') continue;
      const name = it.סוג_שורה === 'מארז'
        ? `מארז ${it.גודל_מארז ?? ''} פטיפורים`.trim()
        : (it.שם_פריט_מותאם || it.מוצרים_למכירה?.שם_מוצר || 'פריט');
      const list = itemsByRecipient.get(it.נמען_id) ?? [];
      list.push({ name, quantity: Number(it.כמות || 1) });
      itemsByRecipient.set(it.נמען_id, list);
    }
  }

  // Every stop needs its own token for the "mark delivered" link.
  for (const s of stops) {
    if (s.delivery_token) continue;
    const token = randomBytes(32).toString('hex');
    const { error: tokErr } = await supabase
      .from('משלוחים')
      .update({ delivery_token: token })
      .eq('id', s.id)
      .is('delivery_token', null);
    if (tokErr) return dbErrorResponse(tokErr, 'orders/[id]/courier-message save token');
    // A parallel request may have written its own token first — read back the stored one.
    const { data: fresh } = await supabase.from('משלוחים').select('delivery_token').eq('id', s.id).maybeSingle();
    s.delivery_token = (fresh?.delivery_token as string | null) || token;
  }

  const origin = req.headers.get('origin') || process.env.NEXT_PUBLIC_APP_URL || '';
  const messageStops: CourierStop[] = stops.map(s => {
    const r = s.נמען_id ? recipientById.get(s.נמען_id) : undefined;
    return {
      recipientName:  r?.שם_נמען || null,
      recipientPhone: r?.טלפון_נמען || null,
      addressStreet:  s.כתובת || r?.כתובת || null,
      addressCity:    s.עיר || r?.עיר || null,
      deliveryDate:   s.תאריך_משלוח,
      deliveryTime:   s.שעת_משלוח,
      deliveryNotes:  s.הוראות_משלוח || r?.הוראות_משלוח || null,
      items:          s.נמען_id ? itemsByRecipient.get(s.נמען_id) ?? [] : [],
      deliveryUpdateUrl: `${origin}/delivery-update/${s.delivery_token}`,
    };
  });

  const text = buildCourierMultiStopWhatsAppMessage(messageStops, order.מספר_הזמנה || null);
  const intl = phoneDigits.startsWith('0') ? `972${phoneDigits.slice(1)}` : phoneDigits;
  const whatsappUrl = `https://wa.me/${intl}?text=${encodeURIComponent(text)}`;

  console.log('[courier-message] built — order:', params.id, '| stops:', stops.length, '| courier:', courier.id);
  void logActivity({
    actor:       userActor(auth),
    module:      'deliveries',
    action:      'courier_link_sent',
    status:      'success',
    entityType:  'order',
    entityId:    params.id,
    entityLabel: order.מספר_הזמנה ? String(order.מספר_הזמנה) : null,
    title:       stops.length > 1 ? `נשלחו ${stops.length} כתובות לשליח` : 'נשלח קישור לשליח',
    description: `שליח: ${courier.שם_שליח}`,
    metadata:    { courier_id: courier.id, delivery_ids: stops.map(s => s.id) },
    serviceKey:  'delivery_notifications',
    request:     req,
  });

  return NextResponse.json({ whatsapp_url: whatsappUrl, stops: stops.length });
}
