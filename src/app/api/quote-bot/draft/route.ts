export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse, serverErrorResponse } from '@/lib/api-error';
import { loadSalesCatalog } from '@/lib/quotes-server';
import type { Quote } from '@/lib/quotes';
import { buildDraft, buildSystemPrompt, draftRequestSchema, redactConversation } from '@/lib/quote-bot';
import { loadBotSettings, readConversation } from '@/lib/quote-bot-server';

// POST /api/quote-bot/draft { customerId, text, images[] } → { data: QuoteDraft }
// Reads a customer conversation and returns an unsaved quote draft. The
// conversation itself is not stored or logged; saving goes through the
// regular POST /api/quotes after the owner reviewed the draft.
export async function POST(req: NextRequest) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();

  const parsed = draftRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { customerId, text, images } = parsed.data;

  try {
    const supabase = createAdminClient();
    const [custRes, catRes, setRes] = await Promise.all([
      supabase.from('לקוחות').select('id, שם_פרטי, שם_משפחה, טלפון, אימייל, סוג_לקוח, פטור_ממעמ').eq('id', customerId).maybeSingle(),
      loadSalesCatalog(supabase),
      loadBotSettings(supabase),
    ]);
    if (custRes.error) return dbErrorResponse(custRes.error, 'quote-bot/draft customer');
    if (catRes.error || !catRes.data) return dbErrorResponse(catRes.error, 'quote-bot/draft catalog');
    if (setRes.error) return dbErrorResponse(setRes.error, 'quote-bot/draft settings');
    const customer = custRes.data as unknown as NonNullable<Quote['לקוחות']> | null;
    if (!customer) return NextResponse.json({ error: 'הלקוח לא נמצא' }, { status: 400 });

    const now = new Date();
    const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const weekday = now.toLocaleDateString('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'long' });
    const clean = redactConversation(text, [`${customer.שם_פרטי} ${customer.שם_משפחה}`, customer.שם_פרטי, customer.שם_משפחה]);

    const result = await readConversation(buildSystemPrompt(setRes.settings, catRes.data, customer.סוג_לקוח), clean, images, `${today} (${weekday})`);
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ data: buildDraft(result.answer, catRes.data, setRes.settings, customer, today) });
  } catch (err) {
    return serverErrorResponse(err, 'quote-bot/draft');
  }
}
