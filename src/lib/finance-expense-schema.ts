// Server-side validation for expense writes (/api/finance/expenses*).
import { z } from 'zod';
import { round2, EXPENSE_BOXES } from '@/lib/finance';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'תאריך לא תקין').refine(s => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, 'תאריך לא תקין');

const optText = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform(v => (v ? v : null));

// Negative = supplier credit (זיכוי), migration 078.
const money = z.coerce.number().finite().min(-100_000_000).max(100_000_000).transform(round2);

export const expenseInputSchema = z.object({
  תאריך:       isoDate,
  ספק_id:      z.string().uuid().optional().nullable().transform(v => v ?? null),
  שם_ספק:      optText(200),
  קטגוריה:     z.string().trim().min(1, 'קטגוריה היא שדה חובה').max(100),
  תיאור:       optText(500),
  סכום:        money.refine(n => n !== 0, 'סכום לא יכול להיות 0'),
  מעמ:         money.default(0),
  מספר_מסמך:   optText(100),
  אמצעי_תשלום: optText(100),
  הערות:       optText(1000),
  // Migration 062. Sent only once the column exists (see GET longTermReady).
  השקעה_לטווח_ארוך: z.boolean().optional(),
  // Migration 065. Sent only once the column exists (see GET boxReady).
  קופה: z.enum(EXPENSE_BOXES, { message: 'קופה לא תקינה' }).optional(),
}).refine(e => e.מעמ === 0 || (Math.sign(e.מעמ) === Math.sign(e.סכום) && Math.abs(e.מעמ) <= Math.abs(e.סכום)), { message: 'המע"מ לא יכול להיות גדול מהסכום', path: ['מעמ'] });

export type ExpenseInput = z.infer<typeof expenseInputSchema>;

const bulkIds = z.array(z.string().uuid('מזהה לא תקין')).min(1, 'לא נבחרו הוצאות').max(1000, 'אפשר לבחור עד 1000 הוצאות בפעם אחת');
const bulkText = (max: number) => z.string().trim().min(1, 'ערך ריק לא תקין').max(max).optional();

/** Bulk edit / delete of selected expenses. Unknown fields (amounts, box…) are refused. */
export const expenseBulkSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('delete'), ids: bulkIds }),
  z.object({
    action: z.literal('update'),
    ids: bulkIds,
    changes: z.object({
      תאריך:       isoDate.optional(),
      ספק_id:      z.string().uuid('ספק לא תקין').nullish(),
      שם_ספק:      bulkText(200),
      קטגוריה:     bulkText(100),
      תיאור:       bulkText(500),
      אמצעי_תשלום: bulkText(100),
      הערות:       bulkText(1000),
      מעמ:         z.enum(['included', 'none'], { message: 'מע"מ לא תקין' }).optional(),
      השקעה_לטווח_ארוך: z.boolean().optional(),
    }).strict('שדה לא מוכר').refine(c => Object.values(c).some(v => v != null), 'לא נבחר שום שינוי'),
  }),
]);

export const EXPENSES_MIGRATION_HINT =
  'טבלת ההוצאות עדיין לא קיימת. יש להריץ את מיגרציה 057 (supabase/migrations/057_expenses.sql) ב-Supabase SQL Editor.';

/** True when PostgREST/Postgres says the table doesn't exist yet. */
export function isMissingTable(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' ||
    /could not find the table|relation .* does not exist/i.test(error.message ?? '');
}

export const CREDIT_MIGRATION_HINT =
  'כדי לקלוט זיכויים (סכומים במינוס) — יש להריץ את מיגרציה 078 (supabase/migrations/078_expense_credits.sql) ב-Supabase SQL Editor.';

/** True when the DB still refuses negative amounts (migration 078 not run yet). */
export function isCreditConstraintError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '23514' && /סכום_check|מעמ_check|מעמ_לא_גדול/.test(error.message ?? '');
}

export const HOME_BOX_MIGRATION_HINT =
  'כדי להשתמש בקופת בית — יש להריץ את מיגרציה 072 (supabase/migrations/072_home_expense_box.sql) ב-Supabase SQL Editor.';

/** True when the DB still has the old box constraint (migration 072 not run yet). */
export function isBoxConstraintError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '23514' && /קופה_check/.test(error.message ?? '');
}
