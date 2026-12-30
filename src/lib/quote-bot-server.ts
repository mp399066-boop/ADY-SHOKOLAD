// Server-only: the quote bot's stored settings and its call to Claude.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { botAnswerSchema, EMPTY_BOT_SETTINGS, parseStoredSettings, type BotAnswer, type QuoteBotSettings } from '@/lib/quote-bot';

export const QUOTE_BOT_SETTINGS_KEY = 'quote_bot_settings';

export async function loadBotSettings(supabase: SupabaseClient): Promise<{ settings: QuoteBotSettings; saved: boolean; error: { code?: string | null; message?: string | null } | null }> {
  const { data, error } = await supabase.from('system_config').select('value').eq('key', QUOTE_BOT_SETTINGS_KEY).maybeSingle();
  const stored = parseStoredSettings((data as { value: string | null } | null)?.value);
  return { settings: stored ?? EMPTY_BOT_SETTINGS, saved: stored != null, error };
}

export type BotImage = { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string };
export type BotResult = { answer: BotAnswer } | { error: string; status: number };

const BUSY = 'שירות הבינה המלאכותית עמוס כרגע. נסו שוב בעוד דקה.';
const UNREADABLE = 'הבוט לא הצליח להכין הצעה מהשיחה הזו. נסו שוב, או השאירו רק את החלק שקשור להזמנה.';

/** Reads one conversation. Logs carry error types and token counts only. */
export async function readConversation(system: string, text: string, images: BotImage[], todayLabel: string): Promise<BotResult> {
  if (!process.env.ANTHROPIC_API_KEY) {
    return { status: 503, error: 'הבוט עדיין לא מחובר. יש להוסיף ב-Vercel את המפתח ANTHROPIC_API_KEY.' };
  }
  // One attempt inside the function's 60 seconds; the owner can press again.
  const client = new Anthropic({ timeout: 55_000, maxRetries: 0 });
  try {
    const res = await client.beta.messages.parse({
      model: 'claude-opus-5-6',
      max_tokens: 16_000,
      // If a safety check declines the request, a fallback model answers it.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(botAnswerSchema) },
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{
        role: 'user',
        content: [
          ...images.map(i => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType, data: i.data } })),
          {
            type: 'text' as const,
            text: `Today: ${todayLabel}.\n${images.length ? 'The attached images are screenshots of the conversation, in order.\n' : ''}${text ? `<conversation>\n${text}\n</conversation>\n` : ''}Prepare the quote draft.`,
          },
        ],
      }],
    });
    console.log('[quote-bot] usage', { model: res.model, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
    if (res.stop_reason !== 'end_turn' || !res.parsed_output) return { status: 502, error: UNREADABLE };
    return { answer: res.parsed_output };
  } catch (err) {
    console.error('[quote-bot] call failed', { type: err instanceof Anthropic.APIError ? err.type ?? 'connection' : 'unreadable_answer', status: err instanceof Anthropic.APIError ? err.status ?? null : null });
    if (err instanceof Anthropic.APIConnectionTimeoutError) return { status: 504, error: 'ההכנה ארכה יותר מדי זמן. נסו שוב עם שיחה קצרה יותר.' };
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return { status: 503, error: 'המפתח של שירות הבינה המלאכותית אינו תקין. יש לבדוק את ANTHROPIC_API_KEY ב-Vercel.' };
    if (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.InternalServerError || err instanceof Anthropic.APIConnectionError) return { status: 503, error: BUSY };
    if (err instanceof Anthropic.BadRequestError) return { status: 502, error: 'שירות הבינה המלאכותית דחה את הבקשה. ייתכן שנגמרה היתרה בחשבון, או שהתמונה אינה קריאה.' };
    return { status: 502, error: UNREADABLE };
  }
}
