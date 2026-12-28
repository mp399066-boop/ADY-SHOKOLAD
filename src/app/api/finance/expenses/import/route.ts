export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdminUser, forbiddenResponse } from '@/lib/auth/requireAuthorizedUser';
import { canonicalCategory } from '@/lib/expense-category';
import { checkRows } from '@/lib/finance-import-dedupe';
import { fetchAllPages } from '@/lib/supabase/fetch-all';
import { expenseInputSchema, isMissingTable, isCreditConstraintError, CREDIT_MIGRATION_HINT, EXPENSES_MIGRATION_HINT } from '@/lib/finance-expense-schema';

// POST /api/finance/expenses/import  { rows: ExpenseInput[], dryRun?, force?: number[] }
// Bulk insert of expenses parsed (client-side) from a bookkeeping export.
//   dryRun=true → writes nothing; returns the status of every row (new / already
//                 saved / repeated in the file / invalid) for the preview.
//   otherwise   → inserts the new rows. A duplicate (same תאריך, סכום, שם_ספק,
//                 מספר_מסמך) is skipped unless its index is listed in "force" —
//                 the user ticked it in the preview.

const MAX_ROWS = 5000;
const bodySchema = z.object({
  rows: z.array(z.unknown()).min(1, 'אין שורות לייבוא').max(MAX_ROWS, `ניתן לייבא עד ${MAX_ROWS} שורות בכל פעם`),
  dryRun: z.boolean().optional(),
  force: z.array(z.number().int().min(0).max(MAX_ROWS - 1)).max(MAX_ROWS).optional(),
});

interface SavedExpense {
  id: string; תאריך: string; סכום: number; שם_ספק: string | null; מספר_מסמך: string | null;
  תיאור: string | null; קטגוריה: string; מקור: string | null; תאריך_יצירה: string | null;
}

const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export async function POST(req: NextRequest) {
  const auth = await requireAdminUser();
  if (!auth) return forbiddenResponse();

  const body = await req.json().catch(() => null);
  const outer = bodySchema.safeParse(body);
  if (!outer.success) {
    return NextResponse.json({ error: outer.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }

  const { dryRun = false } = outer.data;
  const force = new Set(outer.data.force ?? []);
  const valid: z.infer<typeof expenseInputSchema>[] = [];
  const validIndex: number[] = []; // position of each valid row in the request
  const invalid: { row: number; error: string }[] = [];
  outer.data.rows.forEach((raw, i) => {
    const p = expenseInputSchema.safeParse(raw);
    if (p.success) {
      valid.push({ ...p.data, קטגוריה: canonicalCategory(p.data.קטגוריה), ספק_id: null }); // imports never trust a client-sent supplier id
      validIndex.push(i);
    }
    else invalid.push({ row: i + 1, error: p.error.issues[0]?.message ?? 'שורה לא תקינה' });
  });
  if (valid.length === 0 && !dryRun) {
    return NextResponse.json({ error: 'לא נמצאו שורות תקינות לייבוא', invalid }, { status: 400 });
  }

  const supabase = createAdminClient();

  // Saved expenses in the date span of the file, to find duplicates.
  let saved: SavedExpense[] = [];
  if (valid.length) {
    const dates = valid.map(r => r.תאריך).sort();
    const { data, error } = await fetchAllPages<SavedExpense>((from, to) => supabase
      .from('הוצאות')
      .select('id, תאריך, סכום, שם_ספק, מספר_מסמך, תיאור, קטגוריה, מקור, תאריך_יצירה')
      .gte('תאריך', dates[0])
      .lte('תאריך', dates[dates.length - 1])
      .order('id', { ascending: true })
      .range(from, to), 200_000);
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: EXPENSES_MIGRATION_HINT }, { status: 400 });
      console.error('[finance/expenses/import] dedupe read failed', { code: error.code });
      return NextResponse.json({ error: dryRun ? 'בדיקת הכפילויות נכשלה' : 'הייבוא נכשל' }, { status: 500 });
    }
    saved = data;
  }
  const checks = checkRows(valid, saved);

  if (dryRun) {
    const result: Record<string, unknown>[] = outer.data.rows.map(() => ({ status: 'invalid' }));
    for (const x of invalid) result[x.row - 1] = { status: 'invalid', error: x.error };
    checks.forEach((ch, i) => {
      result[validIndex[i]] = ch.status === 'repeat' ? { status: 'repeat', of: validIndex[ch.of] } : ch;
    });
    return NextResponse.json({ checks: result });
  }

  // Match supplier names to supplier cards (exact, case/space-insensitive).
  const { data: suppliers } = await supabase.from('ספקים').select('id, שם_ספק');
  const supplierByName = new Map<string, string>();
  for (const s of (suppliers ?? []) as { id: string; שם_ספק: string }[]) supplierByName.set(norm(s.שם_ספק), s.id);

  const toInsert: Record<string, unknown>[] = [];
  let duplicates = 0;
  for (let i = 0; i < valid.length; i++) {
    const r = valid[i];
    if (checks[i].status !== 'new' && !force.has(validIndex[i])) { duplicates++; continue; }
    toInsert.push({
      ...r,
      ספק_id: r.שם_ספק ? supplierByName.get(norm(r.שם_ספק)) ?? null : null,
      מקור: 'ייבוא',
      נוצר_על_ידי: auth.email ?? null,
    });
  }

  // Credits first: if migration 078 is missing, the very first batch is refused
  // and nothing is written (never expenses without their credits).
  toInsert.sort((a, b) => Number(a['סכום']) - Number(b['סכום']));

  for (let i = 0; i < toInsert.length; i += 500) {
    const { error } = await supabase.from('הוצאות').insert(toInsert.slice(i, i + 500));
    if (error) {
      if (isCreditConstraintError(error)) return NextResponse.json({ error: CREDIT_MIGRATION_HINT }, { status: 400 });
      console.error('[finance/expenses/import] insert failed', { code: error.code, batchStart: i });
      return NextResponse.json({
        error: `הייבוא נעצר אחרי ${i} שורות עקב שגיאה. ניתן לייבא שוב את אותו קובץ — שורות שכבר נקלטו ידולגו.`,
      }, { status: 500 });
    }
  }

  console.log('[finance/expenses/import] done', { inserted: toInsert.length, duplicates, invalid: invalid.length });
  return NextResponse.json({ inserted: toInsert.length, duplicates, invalid });
}
