-- 078_expense_credits.sql
-- ---------------------------------------------------------------------------
-- זיכויים מספקים — allow negative amounts in "הוצאות".
--
-- A supplier credit is stored as a negative expense (סכום and מעמ both
-- negative), so it reduces the expenses in every total. Until now the table
-- only accepted amounts >= 0.
--
-- Existing rows are not changed.
-- Run manually in Supabase SQL Editor. Safe to run more than once.
-- ---------------------------------------------------------------------------

BEGIN;

ALTER TABLE "הוצאות" DROP CONSTRAINT IF EXISTS "הוצאות_סכום_check";
ALTER TABLE "הוצאות" DROP CONSTRAINT IF EXISTS "הוצאות_מעמ_check";
ALTER TABLE "הוצאות" DROP CONSTRAINT IF EXISTS "הוצאות_מעמ_לא_גדול_מסכום";
ALTER TABLE "הוצאות" DROP CONSTRAINT IF EXISTS "הוצאות_סימן_סכום_ומעמ";

-- VAT has the same sign as the amount and is never larger than it.
ALTER TABLE "הוצאות"
  ADD CONSTRAINT "הוצאות_סימן_סכום_ומעמ" CHECK (
    ("סכום" >= 0 AND "מעמ" >= 0 AND "מעמ" <= "סכום")
    OR ("סכום" < 0 AND "מעמ" <= 0 AND "מעמ" >= "סכום")
  );

COMMIT;

-- Verify (read-only): only הוצאות_סימן_סכום_ומעמ should mention סכום / מעמ.
SELECT conname, pg_get_constraintdef(oid) AS def
  FROM pg_constraint
 WHERE conrelid = '"הוצאות"'::regclass AND contype = 'c';
