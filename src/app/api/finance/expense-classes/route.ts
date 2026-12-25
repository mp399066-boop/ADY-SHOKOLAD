export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { fetchAllPages } from '@/lib/supabase/fetch-all';
import { ASSIGNMENT_KINDS, EXPENSE_CLASSES, NO_SUPPLIER, cleanName, type AssignmentKind, type ExpenseAssignment, type ExpenseClass } from '@/lib/finance-dashboard';

// Which dashboard class each expense category / supplier belongs to.
// Stored in system_config (migration 050), one row per assignment:
//   key = expense_class:<category|supplier>:<name>, value = the class.
//
// GET → { data: ExpenseAssignment[] }
// PUT { kind, name, cls } → set one assignment; cls null removes it.

const PREFIX = 'expense_class:';

const putSchema = z.object({
  kind: z.enum(ASSIGNMENT_KINDS, { message: 'סוג שיוך לא תקין' }),
  name: z.string().max(200, 'השם ארוך מדי').transform(cleanName).refine(s => s.length > 0, 'חסר שם לשיוך'),
  cls: z.enum(EXPENSE_CLASSES, { message: 'שיוך לא תקין' }).nullable(),
}).refine(v => !(v.kind === 'supplier' && v.name === NO_SUPPLIER), 'אי אפשר לשייך הוצאות ללא ספק לפי ספק');

export async function GET() {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const supabase = createAdminClient();
  const { data, error } = await fetchAllPages<{ key: string; value: string | null }>((from, to) => supabase
    .from('system_config').select('key, value').like('key', `${PREFIX}%`).order('key').range(from, to));
  if (error) return dbErrorResponse(error, 'finance/expense-classes GET');

  const list: ExpenseAssignment[] = [];
  for (const row of data) {
    const rest = row.key.slice(PREFIX.length);
    const sep = rest.indexOf(':');
    const kind = rest.slice(0, sep) as AssignmentKind;
    const cls = row.value as ExpenseClass;
    if (ASSIGNMENT_KINDS.includes(kind) && EXPENSE_CLASSES.includes(cls)) list.push({ kind, name: rest.slice(sep + 1), cls });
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
  const { kind, name, cls } = parsed.data;
  const key = `${PREFIX}${kind}:${name}`;
  const table = createAdminClient().from('system_config');
  const { error } = cls === null
    ? await table.delete().eq('key', key)
    : await table.upsert({ key, value: cls, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) return dbErrorResponse(error, 'finance/expense-classes PUT');
  return NextResponse.json({ data: { kind, name, cls } });
}
