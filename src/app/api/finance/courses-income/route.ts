export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { round2 } from '@/lib/finance';
import { COURSES_METHODS, type CoursesIncome, type CoursesMethod } from '@/lib/courses-income';

// Hand-typed courses income, stored in system_config (migration 050):
//   key = courses_income:<YYYY-MM>:<method>, value = the amount.
//
// GET ?year=2026 → { data: CoursesIncome[] }
// PUT { month, method, amount } → set one amount; null clears it.

const PREFIX = 'courses_income:';

const putSchema = z.object({
  month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'חודש לא תקין'),
  method: z.enum(COURSES_METHODS, { message: 'אמצעי תשלום לא תקין' }),
  amount: z.number({ message: 'סכום לא תקין' }).finite().min(0, 'סכום לא יכול להיות שלילי').max(100_000_000, 'הסכום גדול מדי').transform(round2).nullable(),
});

export async function GET(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const year = new URL(req.url).searchParams.get('year') ?? '';
  if (!/^20\d{2}$/.test(year)) return NextResponse.json({ error: 'שנה לא תקינה' }, { status: 400 });

  // At most 12 months × 3 methods, so no paging is needed.
  const { data, error } = await createAdminClient().from('system_config').select('key, value').like('key', `${PREFIX}${year}-%`);
  if (error) return dbErrorResponse(error, 'finance/courses-income GET');

  const list: CoursesIncome[] = [];
  for (const row of (data ?? []) as { key: string; value: string | null }[]) {
    const [month, method] = row.key.slice(PREFIX.length).split(':');
    const amount = Number(row.value);
    if (COURSES_METHODS.includes(method as CoursesMethod) && amount > 0) list.push({ month, method: method as CoursesMethod, amount });
  }
  return NextResponse.json({ data: list });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { month, method, amount } = parsed.data;
  const key = `${PREFIX}${month}:${method}`;
  const table = createAdminClient().from('system_config');
  const { error } = amount
    ? await table.upsert({ key, value: String(amount), updated_at: new Date().toISOString() }, { onConflict: 'key' })
    : await table.delete().eq('key', key);
  if (error) return dbErrorResponse(error, 'finance/courses-income PUT');
  return NextResponse.json({ data: { month, method, amount: amount ?? 0 } });
}
