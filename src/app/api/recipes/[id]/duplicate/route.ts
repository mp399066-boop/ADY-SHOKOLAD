export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { duplicateRecipe } from '@/lib/recipe-layers-server';

// POST /api/recipes/[id]/duplicate { שם_מתכון } → a full copy of the recipe,
// its layers copied as well.
const uuid = z.string().uuid();
const schema = z.object({ שם_מתכון: z.string().trim().min(1).max(300) });

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  if (!uuid.safeParse(id).success) return NextResponse.json({ error: 'מזהה מתכון לא תקין' }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'יש להזין שם למתכון החדש' }, { status: 400 });
  const supabase = createAdminClient();

  const res = await duplicateRecipe(supabase, id, parsed.data.שם_מתכון);
  if ('notFound' in res) return NextResponse.json({ error: 'המתכון לא נמצא' }, { status: 404 });
  if ('error' in res) return dbErrorResponse(res.error, 'recipes/duplicate');
  return NextResponse.json({ data: res }, { status: 201 });
}
