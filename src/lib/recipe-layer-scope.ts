// Server-only: where does an edit made to a layer inside a cake apply?
//
// By default only in that cake: if the layer is used anywhere else, the cake
// gets its own copy first and the edit goes there. 'all' edits the layer
// itself, everywhere it is used. With no choice made yet the caller answers
// 409 with the other users of the layer, so the screen can ask.
import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dbErrorResponse } from '@/lib/api-error';
import { isMissingTable } from '@/lib/finance-expense-schema';
import { normalizeName } from '@/lib/order-profit';
import { layerCopyName } from '@/lib/recipe-layers';
import { duplicateRecipe, loadRecipeLayers, removeRecipes } from '@/lib/recipe-layers-server';

export const layerScopeSchema = z.object({
  /** The cake the layer is being edited in. */
  בתוך_מתכון_id: z.string().uuid('מזהה מתכון לא תקין').nullish(),
  היקף: z.enum(['here', 'all']).nullish(),
});
type Scope = z.infer<typeof layerScopeSchema>;

const ROUTE = 'recipes/layer-scope';

/**
 * The recipe id the edit should be written to, or the response to return.
 * `quantities` (line id → quantity) are written straight into a new copy;
 * `copied` tells the caller they are already in.
 */
export async function resolveLayerScope(
  supabase: SupabaseClient, layerId: string, scope: Scope, quantities?: Map<string, number>,
): Promise<{ id: string; copied: boolean } | { response: NextResponse }> {
  const cakeId = scope.בתוך_מתכון_id;
  if (!cakeId || scope.היקף === 'all') return { id: layerId, copied: false };

  const layers = await loadRecipeLayers(supabase);
  if (layers.error) return { response: dbErrorResponse(layers.error, ROUTE) };
  if (!layers.byParent.get(cakeId)?.some(l => l.שכבה_id === layerId)) {
    return { response: NextResponse.json({ error: 'השכבה כבר לא נמצאת במתכון הזה — רענני את העמוד ונסי שוב' }, { status: 409 }) };
  }
  const cakeIds = [...layers.byParent].filter(([, ls]) => ls.some(l => l.שכבה_id === layerId)).map(([id]) => id);
  const [cakesRes, costLinksRes] = await Promise.all([
    supabase.from('מתכונים').select('id, שם_מתכון, production_target_type, production_target_id').in('id', cakeIds),
    supabase.from('מתכוני_עלות').select('עלות_id').eq('מתכון_id', layerId),
  ]);
  if (cakesRes.error) return { response: dbErrorResponse(cakesRes.error, ROUTE) };
  if (costLinksRes.error && !isMissingTable(costLinksRes.error)) return { response: dbErrorResponse(costLinksRes.error, ROUTE) };
  type Cake = { id: string; שם_מתכון: string; production_target_type: string | null; production_target_id: string | null };
  const cakes = cakesRes.data as unknown as Cake[];
  const cake = cakes.find(c => c.id === cakeId);
  if (!cake) return { response: NextResponse.json({ error: 'המתכון לא נמצא' }, { status: 404 }) };

  // Products on /costs that list the layer directly. The cake's own product
  // follows the cake; every other one is another user of the layer.
  type CostRow = { id: string; שם: string; סוג_יעד: string | null; יעד_id: string | null };
  const costIds = ((costLinksRes.data ?? []) as unknown as { עלות_id: string }[]).map(l => l.עלות_id);
  const costRes = costIds.length
    ? await supabase.from('עלויות_מוצרים').select('id, שם, סוג_יעד, יעד_id').in('id', costIds)
    : { data: [], error: null };
  if (costRes.error) return { response: dbErrorResponse(costRes.error, ROUTE) };
  const costRows = costRes.data as unknown as CostRow[];
  const isOwn = (r: CostRow) => normalizeName(r.שם) === normalizeName(cake.שם_מתכון)
    || (!!r.יעד_id && r.יעד_id === cake.production_target_id && r.סוג_יעד === cake.production_target_type);

  const others = [...new Set([
    ...cakes.filter(c => c.id !== cakeId).map(c => c.שם_מתכון),
    ...costRows.filter(r => !isOwn(r)).map(r => r.שם),
  ])];
  if (!others.length) return { id: layerId, copied: false };
  if (!scope.היקף) {
    return { response: NextResponse.json({ code: 'layer_shared', others, error: 'השכבה נמצאת גם במתכונים אחרים' }, { status: 409 }) };
  }

  const copy = await duplicateRecipe(supabase, layerId, source => layerCopyName(source, cake.שם_מתכון), quantities);
  if ('notFound' in copy) return { response: NextResponse.json({ error: 'המתכון לא נמצא' }, { status: 404 }) };
  if ('error' in copy) return { response: dbErrorResponse(copy.error, ROUTE) };

  const repoint = (from: string, to: string) => supabase
    .from('שכבות_מתכון').update({ שכבה_id: to }).eq('מתכון_id', cakeId).eq('שכבה_id', from).select('id');
  const moved = await repoint(layerId, copy.id);
  if (moved.error || !moved.data?.length) {
    await removeRecipes(supabase, [copy.id]);
    return { response: moved.error
      ? dbErrorResponse(moved.error, ROUTE)
      : NextResponse.json({ error: 'המתכון השתנה בינתיים — רענני את העמוד ונסי שוב' }, { status: 409 }) };
  }
  // The same product on /costs moves to the copy too, so its cost follows the edit.
  const ownIds = costRows.filter(isOwn).map(r => r.id);
  if (ownIds.length) {
    const { error } = await supabase.from('מתכוני_עלות').update({ מתכון_id: copy.id }).eq('מתכון_id', layerId).in('עלות_id', ownIds);
    if (error) {
      const back = await repoint(copy.id, layerId);
      if (!back.error) await removeRecipes(supabase, [copy.id]);
      return { response: dbErrorResponse(error, ROUTE) };
    }
    // Older single-recipe column, kept in step for screens that still read it.
    const legacy = await supabase.from('עלויות_מוצרים').update({ מתכון_id: copy.id }).eq('מתכון_id', layerId).in('id', ownIds);
    if (legacy.error) console.error(`[${ROUTE}] legacy cost link not moved`, { code: legacy.error.code });
  }
  return { id: copy.id, copied: true };
}
