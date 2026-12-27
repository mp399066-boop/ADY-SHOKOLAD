export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { layersSchema } from '@/lib/recipe-layers-server';
import { layerScopeSchema, resolveLayerScope } from '@/lib/recipe-layer-scope';

// PATCH /api/recipes/[id]/quantities — quantities edited in place on the recipe
// card. Only the numbers sent are changed; lines, units and names stay as they
// are. Updates are matched on the recipe id, so a line of another recipe can't
// be reached through this one.
const schema = z.object({
  רכיבים: z.array(z.object({
    id: z.string().uuid('רכיב לא תקין'),
    כמות_נדרשת: z.number({ invalid_type_error: 'כמות לא תקינה' }).finite('כמות לא תקינה').positive('הכמות חייבת להיות גדולה מאפס').max(1_000_000, 'הכמות גדולה מדי'),
  })).max(200).default([]),
  שכבות: layersSchema.default([]),
}).merge(layerScopeSchema).refine(b => b.רכיבים.length + b.שכבות.length > 0, 'לא נשלחו כמויות לשינוי');

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'מזהה מתכון לא תקין' }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  const supabase = createAdminClient();

  // A layer edited inside a cake: the change may belong in that cake's own copy.
  const target = await resolveLayerScope(supabase, id, parsed.data, new Map(parsed.data.רכיבים.map(l => [l.id, l.כמות_נדרשת])));
  if ('response' in target) return target.response;
  if (target.copied) return NextResponse.json({ success: true, id: target.id });

  const results = await Promise.all([
    ...parsed.data.רכיבים.map(l => supabase.from('רכיבי_מתכון')
      .update({ כמות_נדרשת: l.כמות_נדרשת }).eq('id', l.id).eq('מתכון_id', id).select('id')),
    ...parsed.data.שכבות.map(l => supabase.from('שכבות_מתכון')
      .update({ כמות_אצוות: l.כמות_אצוות }).eq('מתכון_id', id).eq('שכבה_id', l.שכבה_id).select('id')),
  ]);
  const failed = results.find(r => r.error);
  if (failed) return dbErrorResponse(failed.error, 'recipes/quantities');
  if (results.some(r => !r.data?.length)) {
    return NextResponse.json({ error: 'המתכון השתנה בינתיים — רענני את העמוד ונסי שוב' }, { status: 409 });
  }
  return NextResponse.json({ success: true, id });
}
