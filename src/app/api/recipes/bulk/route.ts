export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse, dbStepErrorResponse } from '@/lib/api-error';
import { isMissingTable } from '@/lib/finance-expense-schema';
import { loadRecipeLayers } from '@/lib/recipe-layers-server';

// POST /api/recipes/bulk — one action on several recipes.
//   delete_preview → what else a delete would affect (nothing is written)
//   delete         → deletes them; כולל_שכבות also deletes their layers that nothing else uses
//   set_yield      → כמות_תוצר for all of them
//   scale          → multiplies every quantity (and a cake's layer amounts) by מכפיל
const ids = z.array(z.string().uuid('מזהה מתכון לא תקין')).min(1, 'לא נבחרו מתכונים').max(200, 'אפשר לבחור עד 200 מתכונים בבת אחת')
  .transform(list => [...new Set(list)]);
const positive = (message: string, max: number) => z.number({ invalid_type_error: message, required_error: message }).finite(message).positive(message).max(max, message);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('delete_preview'), ids }),
  z.object({ action: z.literal('delete'), ids, כולל_שכבות: z.boolean().default(false) }),
  z.object({ action: z.literal('set_yield'), ids, כמות_תוצר: positive('כמות תוצר חייבת להיות מספר חיובי', 1_000_000).refine(n => n >= 0.01, 'כמות תוצר קטנה מדי') }),
  z.object({ action: z.literal('scale'), ids, מכפיל: positive('יש להזין מספר גדול מאפס', 1000) }),
]);
const ROUTE = 'recipes/bulk';
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'נתונים לא תקינים');
  const input = parsed.data;
  const supabase = createAdminClient();

  if (input.action === 'set_yield') {
    const { data, error } = await supabase.from('מתכונים').update({ כמות_תוצר: input.כמות_תוצר }).in('id', input.ids).select('id');
    if (error) return dbErrorResponse(error, ROUTE);
    return NextResponse.json({ count: data?.length ?? 0 });
  }

  if (input.action === 'scale') {
    const [ing, lay] = await Promise.all([
      supabase.from('רכיבי_מתכון').select('id, מתכון_id, חומר_גלם_id, כמות_נדרשת, יחידת_מידה').in('מתכון_id', input.ids),
      supabase.from('שכבות_מתכון').select('id, מתכון_id, שכבה_id, כמות_אצוות').in('מתכון_id', input.ids),
    ]);
    if (ing.error) return dbErrorResponse(ing.error, ROUTE);
    if (lay.error && !isMissingTable(lay.error)) return dbErrorResponse(lay.error, ROUTE);
    const ingRows = (ing.data ?? []) as unknown as { id: string; כמות_נדרשת: unknown }[];
    const layRows = (lay.data ?? []) as unknown as { id: string; כמות_אצוות: unknown }[];
    // Rounded to what the columns keep; a quantity must not vanish on the way.
    const scaled = (value: unknown, decimals: number) => Math.round(Number(value) * input.מכפיל * 10 ** decimals) / 10 ** decimals;
    const lines = ingRows.map(l => ({ ...l, כמות_נדרשת: scaled(l.כמות_נדרשת, 3) }));
    const layers = layRows.map(l => ({ ...l, כמות_אצוות: scaled(l.כמות_אצוות, 4) }));
    if (!lines.length && !layers.length) return bad('במתכונים שנבחרו אין כמויות לעדכון');
    if (ingRows.some((l, i) => Number(l.כמות_נדרשת) > 0 && lines[i].כמות_נדרשת <= 0) || layers.some(l => l.כמות_אצוות <= 0)) {
      return bad('המספר קטן מדי — חלק מהכמויות היו מתאפסות');
    }
    // One statement per table, so a table is never left half-multiplied.
    if (lines.length) {
      const { error } = await supabase.from('רכיבי_מתכון').upsert(lines, { onConflict: 'id' });
      if (error) return dbErrorResponse(error, ROUTE);
    }
    if (layers.length) {
      const { error } = await supabase.from('שכבות_מתכון').upsert(layers, { onConflict: 'id' });
      if (error) {
        // Put the ingredients back, so a retry doesn't multiply them twice.
        if (lines.length) await supabase.from('רכיבי_מתכון').upsert(ingRows, { onConflict: 'id' });
        return dbErrorResponse(error, ROUTE);
      }
    }
    return NextResponse.json({ count: input.ids.length });
  }

  // ── Delete ──────────────────────────────────────────────────────────────
  const selected = new Set(input.ids);
  const all = await loadRecipeLayers(supabase);
  if (all.error) return dbErrorResponse(all.error, ROUTE);
  const layerIds = new Set<string>();           // layers of the selected recipes
  const usedByOthers = new Set<string>();       // layers of any recipe that stays
  for (const [parent, layers] of all.byParent) {
    for (const l of layers) (selected.has(parent) ? layerIds : usedByOthers).add(l.שכבה_id);
  }
  if (input.ids.some(id => usedByOthers.has(id))) return bad('אחד המתכונים שנבחרו הוא שכבה בתוך מתכון אחר, ולכן אי אפשר למחוק אותו', 409);

  // Deleting a recipe also removes it from /costs — the product there loses its cost.
  const relevant = [...new Set([...input.ids, ...layerIds])];
  const links = await supabase.from('מתכוני_עלות').select('מתכון_id, עלות_id').in('מתכון_id', relevant);
  if (links.error && !isMissingTable(links.error)) return dbErrorResponse(links.error, ROUTE);
  const costLinks = (links.data ?? []) as unknown as { מתכון_id: string; עלות_id: string }[];
  const inCosts = new Set(costLinks.map(l => l.מתכון_id));
  const freeLayers = [...layerIds].filter(id => !selected.has(id) && !usedByOthers.has(id) && !inCosts.has(id));

  if (input.action === 'delete_preview') {
    const costIds = [...new Set(costLinks.filter(l => selected.has(l.מתכון_id)).map(l => l.עלות_id))];
    const rows = costIds.length ? await supabase.from('עלויות_מוצרים').select('שם').in('id', costIds) : { data: [], error: null };
    if (rows.error) return dbErrorResponse(rows.error, ROUTE);
    return NextResponse.json({
      costProducts: (rows.data as unknown as { שם: string }[]).map(r => r.שם),
      freeLayers: freeLayers.length,
    });
  }

  const { data, error } = await supabase.from('מתכונים').delete().in('id', input.ids).select('id');
  if (error) return dbErrorResponse(error, ROUTE);
  console.log('[recipes/bulk] deleted', { count: data?.length ?? 0, layers: input.כולל_שכבות ? freeLayers.length : 0, by: auth.email });
  // After the cakes, so nothing refers to the layers any more.
  if (input.כולל_שכבות && freeLayers.length) {
    const res = await supabase.from('מתכונים').delete().in('id', freeLayers);
    if (res.error) return dbStepErrorResponse(res.error, ROUTE, 'המתכונים נמחקו, אבל השכבות שלהם לא');
  }
  return NextResponse.json({ count: data?.length ?? 0 });
}
