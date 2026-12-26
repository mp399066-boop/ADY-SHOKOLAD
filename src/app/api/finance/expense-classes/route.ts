export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { fetchAllPages } from '@/lib/supabase/fetch-all';
import { ASSIGNMENT_KINDS, EXPENSE_CLASSES, NO_SUPPLIER, cleanName, type AssignmentKind, type ExpenseAssignment, type ExpenseClass, type IncomeAssignment } from '@/lib/finance-dashboard';

// Which dashboard class each expense category / supplier belongs to.
// Stored in system_config (migration 050), one row per assignment:
//   key = expense_class:<category|supplier>:<name>, value = the class.
//
// Manual income categories that aren't the business's own (courses / home):
//   key = income_box:<category>, value = 'outside' | 'business'.
//
// GET → { data: ExpenseAssignment[], income: IncomeAssignment[] }
// PUT { kind, name, cls } → set one assignment; cls null removes it.
// PUT { kind: 'income', name, outside } → set one income category.

const PREFIX = 'expense_class:';
const INCOME_PREFIX = 'income_box:';

const nameSchema = z.string().max(200, 'השם ארוך מדי').transform(cleanName).refine(s => s.length > 0, 'חסר שם לשיוך');
const incomeSchema = z.object({ kind: z.literal('income'), name: nameSchema, outside: z.boolean({ message: 'שיוך לא תקין' }) });

const putSchema = z.object({
  kind: z.enum(ASSIGNMENT_KINDS, { message: 'סוג שיוך לא תקין' }),
  name: nameSchema,
  cls: z.enum(EXPENSE_CLASSES, { message: 'שיוך לא תקין' }).nullable(),
}).refine(v => !(v.kind === 'supplier' && v.name === NO_SUPPLIER), 'אי אפשר לשייך הוצאות ללא ספק לפי ספק');

export async function GET() {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const supabase = createAdminClient();
  const load = (prefix: string) => fetchAllPages<{ key: string; value: string | null }>((from, to) => supabase
    .from('system_config').select('key, value').like('key', `${prefix}%`).order('key').range(from, to));
  const [{ data, error: classError }, incomeRes] = await Promise.all([load(PREFIX), load(INCOME_PREFIX)]);
  const error = classError || incomeRes.error;
  if (error) return dbErrorResponse(error, 'finance/expense-classes GET');

  const list: ExpenseAssignment[] = [];
  for (const row of data) {
    const rest = row.key.slice(PREFIX.length);
    const sep = rest.indexOf(':');
    const kind = rest.slice(0, sep) as AssignmentKind;
    const cls = row.value as ExpenseClass;
    if (ASSIGNMENT_KINDS.includes(kind) && EXPENSE_CLASSES.includes(cls)) list.push({ kind, name: rest.slice(sep + 1), cls });
  }
  const income: IncomeAssignment[] = incomeRes.data.map(r => ({ name: r.key.slice(INCOME_PREFIX.length), outside: r.value === 'outside' }));
  return NextResponse.json({ data: list, income });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const body = await req.json().catch(() => null);
  if (body?.kind === 'income') {
    const inc = incomeSchema.safeParse(body);
    if (!inc.success) return NextResponse.json({ error: inc.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
    const { name, outside } = inc.data;
    const { error } = await createAdminClient().from('system_config').upsert(
      { key: `${INCOME_PREFIX}${name}`, value: outside ? 'outside' : 'business', updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) return dbErrorResponse(error, 'finance/expense-classes PUT income');
    return NextResponse.json({ data: { name, outside } });
  }

  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { kind, name, cls } = parsed.data;
  const key = `${PREFIX}${kind}:${name}`;
  const table = createAdminClient().from('system_config');
  const { error } = cls === null
    ? await table.delete().eq('key', key)
    : await table.upsert({ key, value: cls, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) return dbErrorResponse(error, 'finance/expense-classes PUT');
  return NextResponse.json({ data: { kind, name, cls } });
}
