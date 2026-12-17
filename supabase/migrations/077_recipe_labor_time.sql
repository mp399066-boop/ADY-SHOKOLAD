-- 077_recipe_labor_time.sql
-- ---------------------------------------------------------------------------
-- זמן עבודה לפי מתכון (/costs).
--
-- Until now work time was entered per product on /costs. A product is built
-- from several recipes (migration 070), and each recipe takes its own time
-- per batch — so the time now lives on the recipe:
--
--   זמן עבודה ליחידה = Σ (זמן אצווה של המתכון ÷ יחידות של המוצר מאצווה)
--                     + זמן נוסף על המוצר עצמו (הרכבה, אריזה…), אם הוזן
--
-- The column is empty for every recipe, so every current cost stays exactly
-- the same after running this until times are entered.
--
-- Run manually in Supabase SQL Editor (same as prior numbered migrations).
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

ALTER TABLE "מתכונים"
  ADD COLUMN IF NOT EXISTS "זמן_עבודה_דקות" numeric(10,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_מתכונים_זמן_עבודה') THEN
    ALTER TABLE "מתכונים"
      ADD CONSTRAINT "chk_מתכונים_זמן_עבודה"
      CHECK ("זמן_עבודה_דקות" IS NULL OR "זמן_עבודה_דקות" > 0);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- Verify (read-only): the column exists.
SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_name = 'מתכונים' AND column_name = 'זמן_עבודה_דקות';
