export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import {
  LAYERS_MIGRATION_HINT, checkLayers, checkMaterials, loadRecipeLayers, recipeSchema, removeRecipes, saveRecipeLayers,
} from '@/lib/recipe-layers-server';

export async function GET() {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const supabase = createAdminClient();
  const [{ data, error }, layers] = await Promise.all([
    supabase
      .from('מתכונים')
      .select('*, מוצרים_למכירה(שם_מוצר), רכיבי_מתכון(*, מלאי_חומרי_גלם(שם_חומר_גלם, יחידת_מידה))')
      .order('שם_מתכון'),
    loadRecipeLayers(supabase),
  ]);
  if (error) return dbErrorResponse(error, 'recipes');
  if (layers.error) return dbErrorResponse(layers.error, 'recipes');
  const recipes = ((data ?? []) as { id: string }[]).map(r => ({ ...r, שכבות: layers.byParent.get(r.id) ?? [] }));
  return NextResponse.json({ data: recipes, layersReady: layers.ready });
}

const createSchema = recipeSchema.extend({
  מוצר_id: z.preprocess(v => v || null, z.string().uuid('המוצר שנבחר לא תקין').nullable()),
  /** Create the recipe as a new layer of this one. */
  הורה_id: z.string().uuid('מתכון האב לא תקין').nullish(),
});

export async function POST(req: NextRequest) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  const { רכיבים: lines, שכבות: layers = [], מוצר_id: productId, הורה_id: parentId, ...fields } = parsed.data;
  const supabase = createAdminClient();

  if (parentId && layers.length) return NextResponse.json({ error: 'לשכבה לא יכולות להיות שכבות משלה' }, { status: 400 });
  const checks = [await checkMaterials(supabase, lines.map(l => l.חומר_גלם_id)), await checkLayers(supabase, null, layers)];
  for (const c of checks) if (!c.ok) return NextResponse.json({ error: c.error }, { status: c.status });

  let nextOrder = 0;
  if (parentId) {
    const all = await loadRecipeLayers(supabase);
    if (all.error) return dbErrorResponse(all.error, 'recipes');
    if (!all.ready) return NextResponse.json({ error: LAYERS_MIGRATION_HINT }, { status: 400 });
    const siblings = all.byParent.get(parentId) ?? [];
    nextOrder = siblings.length;
    const { data: parent, error } = await supabase.from('מתכונים').select('id').eq('id', parentId).maybeSingle();
    if (error) return dbErrorResponse(error, 'recipes');
    if (!parent) return NextResponse.json({ error: 'מתכון האב לא נמצא' }, { status: 404 });
    if ([...all.byParent.values()].some(ls => ls.some(l => l.שכבה_id === parentId))) {
      return NextResponse.json({ error: 'לשכבה לא יכולות להיות שכבות משלה' }, { status: 400 });
    }
  }
  if (productId) {
    const { data: product, error } = await supabase.from('מוצרים_למכירה').select('id').eq('id', productId).maybeSingle();
    if (error) return dbErrorResponse(error, 'recipes');
    if (!product) return NextResponse.json({ error: 'המוצר לא נמצא במלאי' }, { status: 400 });
  }

  const { data: recipe, error: recipeError } = await supabase
    .from('מתכונים')
    // The product link is what production reads (migration 044) — keep both columns in step.
    .insert({ ...fields, מוצר_id: productId, ...(productId ? { production_target_type: 'sale_product', production_target_id: productId } : {}) })
    .select()
    .single();
  if (recipeError || !recipe) return dbErrorResponse(recipeError, 'recipes');

  const ingRes = lines.length
    ? await supabase.from('רכיבי_מתכון').insert(lines.map(l => ({
        מתכון_id: recipe.id, חומר_גלם_id: l.חומר_גלם_id, כמות_נדרשת: l.כמות_נדרשת, יחידת_מידה: l.יחידת_מידה,
      })))
    : { error: null };
  let stepError = ingRes.error as { code?: string; message?: string } | null;
  if (!stepError && layers.length) stepError = await saveRecipeLayers(supabase, recipe.id, layers) as typeof stepError;
  if (!stepError && parentId) {
    stepError = (await supabase.from('שכבות_מתכון').insert({ מתכון_id: parentId, שכבה_id: recipe.id, כמות_אצוות: 1, סדר: nextOrder })).error;
  }
  if (stepError) {
    await removeRecipes(supabase, [recipe.id]);
    return dbErrorResponse(stepError, 'recipes');
  }

  return NextResponse.json({ data: recipe }, { status: 201 });
}
