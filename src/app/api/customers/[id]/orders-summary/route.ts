export const dynamic = 'force-dynamic';

// POST /api/customers/[id]/orders-summary  { orderIds }
// Read-only: the data behind the "סיכום הזמנות" PDF. Nothing is saved or sent.
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbStepErrorResponse } from '@/lib/api-error';
import { isUuid, loadCustomerOrders, orderIdsSchema } from '@/lib/customer-orders-server';

const bodySchema = z.object({ orderIds: orderIdsSchema(300) });

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const { id } = await props.params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!isUuid(id) || !parsed.success) {
    return NextResponse.json({ error: parsed.error?.errors[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }

  const supabase = createAdminClient();
  const { orders, error } = await loadCustomerOrders(supabase, id, parsed.data.orderIds);
  if (error) return dbStepErrorResponse(error, 'customers/orders-summary', 'טעינת ההזמנות לסיכום נכשלה');
  if (orders.length !== parsed.data.orderIds.length) {
    return NextResponse.json({ error: 'חלק מההזמנות לא נמצאו אצל הלקוח. יש לרענן את הדף ולנסות שוב.' }, { status: 404 });
  }
  return NextResponse.json({ orders });
}
