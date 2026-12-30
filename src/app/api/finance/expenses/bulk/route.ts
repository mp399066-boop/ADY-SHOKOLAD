export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { vatFromGross } from '@/lib/finance';
import { expenseBulkSchema, isMissingTable, EXPENSES_MIGRATION_HINT } from '@/lib/finance-expense-schema';
import { missingColumnMessage } from '@/lib/db-error';

// POST /api/finance/expenses/bulk — one action on several selected expenses.
//   { action: 'delete', ids }
//   { action: 'update', ids, changes } → only the fields sent are changed; the
//     amounts never are. מעמ: 'none' = no VAT, 'included' = 18% inside each amount.

const CHUNK = 200;
const PARALLEL = 10;

export async function POST(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();
  const parsed = expenseBulkSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const input = parsed.data;
  const ids = [...new Set(input.ids)];
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK));
  const supabase = createAdminClient();
  let done = 0;

  const failed = (error: { code?: string | null; message?: string | null }) => {
    if (isMissingTable(error)) return NextResponse.json({ error: EXPENSES_MIGRATION_HINT }, { status: 400 });
    const missing = missingColumnMessage(error);
    if (missing) return NextResponse.json({ error: missing }, { status: 400 });
    console.error('[finance/expenses/bulk POST]', { action: input.action, count: ids.length, done, code: error.code });
    const what = input.action === 'delete' ? 'המחיקה' : 'העדכון';
    return NextResponse.json({ error: done ? `${what} נעצר באמצע — חלק מההוצאות כבר טופלו. אפשר לנסות שוב.` : `${what} נכשל` }, { status: 500 });
  };

  if (input.action === 'delete') {
    for (const chunk of chunks) {
      const { data, error } = await supabase.from('הוצאות').delete().in('id', chunk).select('id');
      if (error) return failed(error);
      done += (data ?? []).length;
    }
    console.log('[finance/expenses/bulk] deleted', { count: done, by: auth.email });
    return NextResponse.json({ count: done });
  }

  const { מעמ: vatMode, ...fields } = input.changes;
  if (fields.ספק_id) {
    const { data: supplier, error } = await supabase.from('ספקים').select('שם_ספק').eq('id', fields.ספק_id).maybeSingle();
    if (error) return failed(error);
    if (!supplier) return NextResponse.json({ error: 'הספק לא נמצא' }, { status: 400 });
    fields.שם_ספק = (supplier as { שם_ספק: string }).שם_ספק;
  } else if (fields.שם_ספק) {
    fields.ספק_id = null; // a free name replaces the linked supplier
  }
  const תאריך_עדכון = new Date().toISOString();

  for (const chunk of chunks) {
    const { data, error } = await supabase
      .from('הוצאות')
      .update({ ...fields, ...(vatMode === 'none' ? { מעמ: 0 } : {}), תאריך_עדכון })
      .in('id', chunk)
      .select('id, סכום');
    if (error) return failed(error);
    const rows = (data ?? []) as unknown as { id: string; סכום: unknown }[];
    done += rows.length;
    if (vatMode !== 'included') continue;
    // The VAT differs per amount: one update per distinct amount.
    const byAmount = new Map<number, string[]>();
    for (const r of rows) byAmount.set(Number(r.סכום), [...(byAmount.get(Number(r.סכום)) ?? []), r.id]);
    const groups = [...byAmount];
    for (let i = 0; i < groups.length; i += PARALLEL) {
      const results = await Promise.all(groups.slice(i, i + PARALLEL).map(([amount, group]) =>
        supabase.from('הוצאות').update({ מעמ: vatFromGross(amount) }).in('id', group).eq('סכום', amount)));
      const bad = results.find(r => r.error)?.error;
      if (bad) return failed(bad);
    }
  }
  return NextResponse.json({ count: done });
}
