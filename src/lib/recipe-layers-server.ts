// Server-only helpers for recipes and their layers (table שכבות_מתכון, migration 079).
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingTable } from '@/lib/finance-expense-schema';
import { fetchAllPages } from '@/lib/supabase/fetch-all';
import { layerCopyName, type RecipeLayer } from '@/lib/recipe-layers';

type DbError = { code?: string | null; message?: string | null };

export const LAYERS_MIGRATION_HINT = 'כדי לשמור שכבות (מתכון בתוך מתכון) יש להריץ את מיגרציה 079 ב-Supabase.';

// ── Input ────────────────────────────────────────────────────────────────
const quantity = (message: string) => z.coerce.number({ invalid_type_error: message }).finite(message).positive(message).max(1_000_000, message);

export const layersSchema = z.array(z.object({
  שכבה_id: z.string().uuid('השכבה שנבחרה לא תקינה'),
  כמות_אצוות: quantity('כמות השכבה חייבת להיות גדולה מאפס').refine(n => n >= 0.0001, 'כמות השכבה קטנה מדי'),
})).max(50, 'יותר מדי שכבות');

// Lines without a chosen material are dropped before validation (same as always).
const ingredientsSchema = z.preprocess(
  v => (Array.isArray(v) ? v.filter(l => l && typeof l === 'object' && typeof l.חומר_גלם_id === 'string' && l.חומר_גלם_id.trim()) : v),
  z.array(z.object({
    id: z.string().nullish(),
    חומר_גלם_id: z.string().uuid('חומר הגלם שנבחר לא תקין'),
    כמות_נדרשת: quantity('כל רכיב חייב כמות גדולה מאפס'),
    יחידת_מידה: z.string({ required_error: 'כל רכיב חייב יחידת מידה' }).trim().min(1, 'כל רכיב חייב יחידת מידה'),
  }), { required_error: 'רשימת רכיבים חסרה', invalid_type_error: 'רשימת רכיבים חסרה' }),
);

export const recipeSchema = z.object({
  שם_מתכון: z.string({ required_error: 'שם המתכון הוא שדה חובה' }).trim().min(1, 'שם המתכון הוא שדה חובה').max(300, 'שם המתכון ארוך מדי'),
  כמות_תוצר: quantity('כמות תוצר חייבת להיות מספר חיובי'),
  הערות: z.string().trim().nullish().transform(v => v || null),
  רכיבים: ingredientsSchema,
  /** Missing = leave the recipe's layers as they are. */
  שכבות: layersSchema.optional(),
});

// ── Read ─────────────────────────────────────────────────────────────────
/** Layers of every recipe, keyed by parent id. ready=false until migration 079 is run. */
export async function loadRecipeLayers(supabase: SupabaseClient): Promise<{
  byParent: Map<string, RecipeLayer[]>; ready: boolean; error: DbError | null;
}> {
  const byParent = new Map<string, RecipeLayer[]>();
  type Row = { מתכון_id: string; שכבה_id: string; כמות_אצוות: unknown };
  type Page = { data: Row[] | null; error: { message: string; code?: string } | null };
  const res = await fetchAllPages<Row>((from, to) =>
    supabase.from('שכבות_מתכון').select('מתכון_id, שכבה_id, כמות_אצוות')
      .order('סדר').order('id').range(from, to) as unknown as PromiseLike<Page>);
  if (res.error) {
    return isMissingTable(res.error) ? { byParent, ready: false, error: null } : { byParent, ready: true, error: res.error };
  }
  for (const r of res.data) {
    const list = byParent.get(r.מתכון_id) ?? [];
    list.push({ שכבה_id: r.שכבה_id, כמות_אצוות: Number(r.כמות_אצוות) || 1 });
    byParent.set(r.מתכון_id, list);
  }
  return { byParent, ready: true, error: null };
}

// ── Validate ─────────────────────────────────────────────────────────────
export type LayerCheck = { ok: true } | { ok: false; error: string; status: number };
const fail = (error: string, status = 400): LayerCheck => ({ ok: false, error, status });

/** May `parentId` (null = a new recipe) be made of these layers? */
export async function checkLayers(supabase: SupabaseClient, parentId: string | null, layers: RecipeLayer[]): Promise<LayerCheck> {
  if (!layers.length) return { ok: true };
  const ids = layers.map(l => l.שכבה_id);
  if (new Set(ids).size !== ids.length) return fail('אותה שכבה נבחרה פעמיים');
  if (parentId && ids.includes(parentId)) return fail('מתכון לא יכול להיות שכבה של עצמו');

  const all = await loadRecipeLayers(supabase);
  if (all.error) return fail('בדיקת השכבות נכשלה', 500);
  if (!all.ready) return fail(LAYERS_MIGRATION_HINT);
  if (parentId && [...all.byParent.values()].some(ls => ls.some(l => l.שכבה_id === parentId))) {
    return fail('המתכון הזה הוא כבר שכבה בתוך מתכון אחר, ולכן אי אפשר להוסיף לו שכבות');
  }
  const { data, error } = await supabase.from('מתכונים').select('id, שם_מתכון').in('id', ids);
  if (error) return fail('בדיקת השכבות נכשלה', 500);
  if ((data ?? []).length !== ids.length) return fail('אחת השכבות לא נמצאה');
  const nested = (data as unknown as { id: string; שם_מתכון: string }[]).find(r => all.byParent.has(r.id));
  if (nested) return fail(`ל"${nested.שם_מתכון}" יש שכבות משלו, ולכן הוא לא יכול להיות שכבה`);
  return { ok: true };
}

/** Every referenced raw material must exist. */
export async function checkMaterials(supabase: SupabaseClient, materialIds: string[]): Promise<LayerCheck> {
  const ids = [...new Set(materialIds)];
  if (!ids.length) return { ok: true };
  const { data, error } = await supabase.from('מלאי_חומרי_גלם').select('id').in('id', ids);
  if (error) return fail('בדיקת חומרי הגלם נכשלה', 500);
  return (data ?? []).length === ids.length ? { ok: true } : fail('אחד מחומרי הגלם לא נמצא במלאי');
}

// ── Write ────────────────────────────────────────────────────────────────
/**
 * Replaces a recipe's layers: saves the new list first, then removes links no
 * longer in it — a failure part-way never leaves the cake without layers.
 */
export async function saveRecipeLayers(supabase: SupabaseClient, parentId: string, layers: RecipeLayer[]): Promise<DbError | null> {
  if (layers.length) {
    const { error } = await supabase.from('שכבות_מתכון').upsert(
      layers.map((l, i) => ({ מתכון_id: parentId, שכבה_id: l.שכבה_id, כמות_אצוות: l.כמות_אצוות, סדר: i })),
      { onConflict: 'מתכון_id,שכבה_id' },
    );
    if (error) return error;
  }
  let del = supabase.from('שכבות_מתכון').delete().eq('מתכון_id', parentId);
  if (layers.length) del = del.not('שכבה_id', 'in', `(${layers.map(l => l.שכבה_id).join(',')})`);
  const { error } = await del;
  // Before migration 079 there is nothing to clear.
  return error && !(isMissingTable(error) && !layers.length) ? error : null;
}

type SourceRecipe = {
  id: string; שם_מתכון: string; כמות_תוצר: number; הערות: string | null;
  יחידת_תפוקה?: string | null; זמן_עבודה_דקות?: number | null;
  רכיבי_מתכון: { id: string; חומר_גלם_id: string | null; כמות_נדרשת: number; יחידת_מידה: string }[] | null;
};

/** The columns a copy takes. No product link and no import code — those belong to the original. */
function copyFields(r: SourceRecipe, id: string, name: string) {
  return {
    id, שם_מתכון: name, כמות_תוצר: r.כמות_תוצר, הערות: r.הערות, מוצר_id: null,
    ...('יחידת_תפוקה' in r ? { יחידת_תפוקה: r.יחידת_תפוקה } : {}),
    ...('זמן_עבודה_דקות' in r ? { זמן_עבודה_דקות: r.זמן_עבודה_דקות } : {}),
  };
}

/**
 * Copies a recipe with its ingredients, and every layer as a recipe of its
 * own, so changing the copy's quantities never touches the original.
 * Everything already written is removed if a later step fails.
 */
export async function duplicateRecipe(
  supabase: SupabaseClient, sourceId: string, name: string | ((source: string) => string),
  /** Source line id → quantity to use in the copy instead of the original's. */
  quantities?: Map<string, number>,
): Promise<{ id: string } | { notFound: true } | { error: DbError }> {
  const all = await loadRecipeLayers(supabase);
  if (all.error) return { error: all.error };
  const layers = all.byParent.get(sourceId) ?? [];

  const { data, error } = await supabase
    .from('מתכונים')
    .select('*, רכיבי_מתכון(id, חומר_גלם_id, כמות_נדרשת, יחידת_מידה)')
    .in('id', [sourceId, ...layers.map(l => l.שכבה_id)]);
  if (error) return { error };
  const byId = new Map((data as unknown as SourceRecipe[]).map(r => [r.id, r]));
  const source = byId.get(sourceId);
  if (!source) return { notFound: true };

  const newId = randomUUID();
  const newName = typeof name === 'string' ? name : name(source.שם_מתכון);
  const copies = [{ from: source, id: newId, name: newName }];
  const links: { מתכון_id: string; שכבה_id: string; כמות_אצוות: number; סדר: number }[] = [];
  layers.forEach((l, i) => {
    const layer = byId.get(l.שכבה_id);
    if (!layer) return;
    const id = randomUUID();
    copies.push({ from: layer, id, name: layerCopyName(layer.שם_מתכון, newName, source.שם_מתכון) });
    links.push({ מתכון_id: newId, שכבה_id: id, כמות_אצוות: l.כמות_אצוות, סדר: i });
  });

  const ingredients = copies.flatMap(c => (c.from.רכיבי_מתכון ?? []).map(i => ({
    מתכון_id: c.id, חומר_גלם_id: i.חומר_גלם_id, כמות_נדרשת: quantities?.get(i.id) ?? i.כמות_נדרשת, יחידת_מידה: i.יחידת_מידה,
  })));
  const ins = await supabase.from('מתכונים').insert(copies.map(c => copyFields(c.from, c.id, c.name)));
  if (ins.error) return { error: ins.error };
  const ingRes = ingredients.length ? await supabase.from('רכיבי_מתכון').insert(ingredients) : { error: null };
  const linkRes = !ingRes.error && links.length ? await supabase.from('שכבות_מתכון').insert(links) : { error: null };
  const failed = ingRes.error || linkRes.error;
  if (failed) {
    await removeRecipes(supabase, copies.map(c => c.id));
    return { error: failed };
  }
  return { id: newId };
}

/** Undo for a half-finished create/copy. Only ever called with ids created in the same request. */
export async function removeRecipes(supabase: SupabaseClient, ids: string[]): Promise<void> {
  const { error } = await supabase.from('מתכונים').delete().in('id', ids);
  if (error) console.error('[recipes] cleanup of a failed copy did not finish', { ids, code: error.code });
}
