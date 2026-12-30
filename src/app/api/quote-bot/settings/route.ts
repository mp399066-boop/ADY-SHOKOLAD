export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireManagementUser, unauthorizedResponse } from '@/lib/auth/requireAuthorizedUser';
import { dbErrorResponse } from '@/lib/api-error';
import { quoteBotSettingsSchema } from '@/lib/quote-bot';
import { loadBotSettings, QUOTE_BOT_SETTINGS_KEY } from '@/lib/quote-bot-server';

// The business information the quote bot relies on, entered once. Stored as
// one JSON value in system_config (migration 050).
//
// GET → { data: QuoteBotSettings, saved: boolean, connected: boolean }
// PUT QuoteBotSettings

export async function GET() {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const { settings, saved, error } = await loadBotSettings(createAdminClient());
  if (error) return dbErrorResponse(error, 'quote-bot/settings GET');
  return NextResponse.json({ data: settings, saved, connected: Boolean(process.env.ANTHROPIC_API_KEY) });
}

export async function PUT(req: NextRequest) {
  const auth = await requireManagementUser();
  if (!auth) return unauthorizedResponse();
  const parsed = quoteBotSettingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'נתונים לא תקינים' }, { status: 400 });
  }
  const { error } = await createAdminClient().from('system_config').upsert(
    { key: QUOTE_BOT_SETTINGS_KEY, value: JSON.stringify(parsed.data), updated_at: new Date().toISOString() },
    { onConflict: 'key' },
  );
  if (error) return dbErrorResponse(error, 'quote-bot/settings PUT');
  return NextResponse.json({ data: parsed.data });
}
