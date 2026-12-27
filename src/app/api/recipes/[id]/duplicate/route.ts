export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { layerCopyName } from '@/lib/recipe-layers';
import { duplicateRecipe, removeRecipes } from '@/lib/recipe-layers-server';

// POST /api/recipes/[id]/duplicate
//   { שם_מתכון }      → a full copy of the recipe, its layers copied as well.
//   { בתוך_מתכון_id } → [id] is a layer of that cake: give the cake its own
//                       copy of the layer, leaving the other cakes untouched.
const uuid = z.string().uuid('מזהה מתכון לא תקין');
const schema = z.union([
  z.object({ בתוך_מתכון_id: uuid }),
  z.object({ שם_מתכון: z.string().trim().min(1).max(300) }),
]);

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  if (!uuid.safeParse(id).success) return NextResponse.json({ error: 'מזהה מתכון לא תקין' }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'יש להזין שם למתכון החדש' }, { status: 400 });
  const supabase = createAdminClient();

  if ('שם_מתכון' in parsed.data) {
    const res = await duplicateRecipe(supabase, id, parsed.data.שם_מתכון);
    if ('notFound' in res) return NextResponse.json({ error: 'המתכון לא נמצא' }, { status: 404 });
    if ('error' in res) return dbErrorResponse(res.error, 'recipes/duplicate');
    return NextResponse.json({ data: res }, { status: 201 });
  }

  const parentId = parsed.data.בתוך_מתכון_id;
  const [{ data: parent, error: pErr }, { data: link, error: lErr }] = await Promise.all([
    supabase.from('מתכונים').select('שם_מתכון').eq('id', parentId).maybeSingle(),
    supabase.from('שכבות_מתכון').select('id').eq('מתכון_id', parentId).eq('שכבה_id', id).maybeSingle(),
  ]);
  if (pErr || lErr) return dbErrorResponse(pErr || lErr, 'recipes/duplicate');
  if (!parent || !link) return NextResponse.json({ error: 'השכבה לא נמצאה במתכון הזה' }, { status: 404 });

  const res = await duplicateRecipe(supabase, id, source => layerCopyName(source, parent.שם_מתכון));
  if ('notFound' in res) return NextResponse.json({ error: 'המתכון לא נמצא' }, { status: 404 });
  if ('error' in res) return dbErrorResponse(res.error, 'recipes/duplicate');
  // Matched on the old layer too, so a second click can't repoint an already-separated link.
  const { data: moved, error } = await supabase
    .from('שכבות_מתכון').update({ שכבה_id: res.id }).eq('id', link.id).eq('שכבה_id', id).select('id');
  if (error || !moved?.length) {
    await removeRecipes(supabase, [res.id]);
    return error
      ? dbErrorResponse(error, 'recipes/duplicate')
      : NextResponse.json({ error: 'השכבה כבר הופרדה' }, { status: 409 });
  }
  return NextResponse.json({ data: res }, { status: 201 });
}
