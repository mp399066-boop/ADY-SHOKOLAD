export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { FIXED_EXPENSES_KEY, fixedExpensesSchema } from '@/lib/fixed-expenses';

// PUT /api/finance/fixed-expenses { list } → replaces the list of fixed monthly
// expenses. It is read as part of GET /api/finance/forecast.
export async function PUT(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();
  const body = await req.json().catch(() => null);
  const parsed = fixedExpensesSchema.safeParse(body?.list);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { error } = await createAdminClient().from('system_config').upsert(
    { key: FIXED_EXPENSES_KEY, value: JSON.stringify(parsed.data), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) return dbErrorResponse(error, 'finance/fixed-expenses PUT');
  return NextResponse.json({ data: parsed.data });
}
