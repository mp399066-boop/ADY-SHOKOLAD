-- 079_recipe_layers.sql
-- ---------------------------------------------------------------------------
-- מתכון בתוך מתכון (/recipes).
--
-- A cake is built from several layers, each a recipe of its own: עוגת ויטרינה
-- = טורט + קראנץ' + קרמו. This table links a recipe to the recipes it is made
-- of. "כמות_אצוות" = how many batches of the layer go into ONE batch of the
-- parent (1 = the layer as written, 0.5 = half of it).
--
-- One level only: a layer cannot have layers of its own (enforced by the API).
--
-- Nothing existing changes: the table starts empty, so every recipe, cost and
-- production run stays exactly the same until layers are added in the app.
--
-- Run manually in Supabase SQL Editor (same as prior numbered migrations).
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "שכבות_מתכון" (
  id              uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  "מתכון_id"      uuid          NOT NULL REFERENCES "מתכונים"(id) ON DELETE CASCADE,
  -- RESTRICT: a recipe that is part of a cake can't be deleted by accident.
  "שכבה_id"       uuid          NOT NULL REFERENCES "מתכונים"(id) ON DELETE RESTRICT,
  "כמות_אצוות"    numeric(12,4) NOT NULL DEFAULT 1 CHECK ("כמות_אצוות" > 0),
  "סדר"           integer       NOT NULL DEFAULT 0,
  "תאריך_יצירה"   timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT "uq_שכבות_מתכון" UNIQUE ("מתכון_id", "שכבה_id"),
  CONSTRAINT "chk_שכבות_מתכון_לא_עצמי" CHECK ("מתכון_id" <> "שכבה_id")
);

CREATE INDEX IF NOT EXISTS "idx_שכבות_מתכון_שכבה" ON "שכבות_מתכון" ("שכבה_id");

-- RLS on, no policies ⇒ deny-all for browser keys; the server's
-- service_role client bypasses it (same posture as every business table).
ALTER TABLE "שכבות_מתכון" ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

-- Verify (read-only): the table exists and is empty.
SELECT count(*) AS "שכבות" FROM "שכבות_מתכון";
