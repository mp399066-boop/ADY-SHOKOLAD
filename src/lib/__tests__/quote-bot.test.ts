import { describe, expect, it } from 'vitest';
import { addDays, buildDraft, buildSystemPrompt, draftRequestSchema, EMPTY_BOT_SETTINGS, keepLatest, parseStoredSettings, redactConversation, type BotAnswer } from '@/lib/quote-bot';
import { quoteInputSchema, type Quote } from '@/lib/quotes';
import type { SalesCatalog } from '@/lib/quotes-server';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const catalog: SalesCatalog = {
  products: [
    { id: A, name: 'פטיפור', sku: null, basePrice: 9, businessOnly: false, category: null, preorder: false },
    { id: B, name: 'מוצר לעסקים', sku: null, basePrice: 5, businessOnly: true, category: null, preorder: false },
  ],
  packages: [{ id: 'k', name: 'מארז 9', size: 9, price: 80, maxKinds: 3 }],
  priceList: [
    { מוצר_id: A, price_type: 'retail', מחיר: 10, min_quantity: null },
    { מוצר_id: A, price_type: 'business_quantity', מחיר: 8, min_quantity: 1 },
    { מוצר_id: A, price_type: 'business_quantity', מחיר: 6, min_quantity: 100 },
  ],
};
const customer = (type: string): NonNullable<Quote['לקוחות']> => ({ id: '33333333-3333-4333-8333-333333333333', שם_פרטי: 'ישראל', שם_משפחה: 'כהן', טלפון: null, אימייל: null, סוג_לקוח: type, פטור_ממעמ: false });
const item = (p: Partial<BotAnswer['items'][number]>): BotAnswer['items'][number] => ({ ref: null, name: 'פריט', quantity: 1, unit_price: null, price_source: 'none', note: null, ...p });
const answer = (p: Partial<BotAnswer>): BotAnswer => ({ summary: 'ס', items: [], discount_type: 'none', discount_value: 0, delivery_fee: 0, delivery_date: null, customer_note: 'שלום', open_questions: [], ...p });
const draft = (p: Partial<BotAnswer>, type = 'פרטי', settings = EMPTY_BOT_SETTINGS) => buildDraft(answer(p), catalog, settings, customer(type), '2026-12-30');

describe('buildDraft', () => {
  it('prices catalog items from the price list, ignoring a price without a source', () => {
    const d = draft({ items: [item({ ref: 'P1', quantity: 5, unit_price: 1 }), item({ ref: 'k1', quantity: 2 })] });
    expect(d.פריטים.map(l => [l.סוג, l.כמות, l.מחיר_ליחידה])).toEqual([['מוצר', 5, 10], ['מארז', 2, 80]]);
    expect(d.checks).toEqual([]);
  });
  it('uses the quantity tier of the whole product quantity', () => {
    const d = draft({ items: [item({ ref: 'P1', quantity: 60 }), item({ ref: 'P1', quantity: 60 })] }, 'עסקי - כמות');
    expect(d.פריטים.map(l => l.מחיר_ליחידה)).toEqual([6, 6]);
  });
  it('flags an agreed price that differs from the list', () => {
    const d = draft({ items: [item({ ref: 'P1', unit_price: 7, price_source: 'conversation' })] });
    expect(d.פריטים[0].מחיר_ליחידה).toBe(7);
    expect(d.checks.join()).toContain('מהשיחה');
  });
  it('turns unknown codes and business-only products into free items to check', () => {
    const d = draft({ items: [item({ ref: 'P99' }), item({ ref: 'P2' })] });
    expect(d.פריטים.every(l => l.סוג === 'ידני' && l.מוצר_id === null && l.מחיר_ליחידה === 0)).toBe(true);
    expect(draft({ items: [item({ ref: 'P2' })] }, 'עסקי').פריטים[0].מוצר_id).toBe(B);
  });
  it('drops impossible values and says so', () => {
    const d = draft({ items: [item({ ref: 'P1', quantity: -3 })], discount_type: 'percent', discount_value: 150, delivery_fee: null, delivery_date: '2026-02-31' });
    expect([d.פריטים[0].כמות, d.סוג_הנחה, d.דמי_משלוח, d.תאריך_אספקה_מבוקש]).toEqual([1, 'ללא', 0, null]);
    expect(d.checks).toHaveLength(4);
  });
  it('rejects a past date, keeps the terms whole and stays saveable', () => {
    const terms = 'ת'.repeat(1200);
    const d = draft({ items: [item({ ref: 'P1' })], delivery_date: '2026-12-29', customer_note: 'א'.repeat(3000) }, 'פרטי', { ...EMPTY_BOT_SETTINGS, terms });
    expect(d.תאריך_אספקה_מבוקש).toBeNull();
    expect(d.תוקף_עד).toBe('2027-01-13');
    expect(d.הערות_ללקוח!.endsWith(terms)).toBe(true);
    expect(quoteInputSchema.safeParse({ ...d, לקוח_id: d.לקוחות.id }).success).toBe(true);
  });
});

describe('conversation handling', () => {
  it('hides senders, names, phones, emails and id numbers but keeps quantities and dates', () => {
    const out = redactConversation('12.3.2026, 14:05 - ישראל כהן: שלום, 250 פטיפורים ל-15/04/2026\n[12/03/2026, 14:06:11] עדי: בשמחה ישראל\n050-1234567 +972 50 123 4567 a.b@c.co.il 123456789', ['ישראל כהן', 'ישראל']);
    expect(out).not.toMatch(/ישראל|עדי|1234567|123 4567|@|123456789/);
    expect(out).toContain('דובר 1: שלום, 250 פטיפורים ל-15/04/2026');
    expect(out).toContain('דובר 2: בשמחה [הלקוח]');
  });
  it('does not touch a name inside another word', () => {
    expect(redactConversation('שירותים של שיר', ['שיר'])).toBe('שירותים של [הלקוח]');
  });
  it('keeps the latest part of a long chat', () => {
    expect(keepLatest('aaa\nbbb\nccc', 6)).toEqual({ text: 'ccc', trimmed: true });
    expect(keepLatest('abc', 6)).toEqual({ text: 'abc', trimmed: false });
  });
  it('needs a conversation', () => {
    expect(draftRequestSchema.safeParse({ customerId: A, text: 'קצר' }).success).toBe(false);
    expect(draftRequestSchema.safeParse({ customerId: A, text: 'שיחה ארוכה מספיק' }).success).toBe(true);
  });
});

describe('settings and prompt', () => {
  it('survives broken stored values', () => {
    expect(parseStoredSettings('{')).toBeNull();
    expect(parseStoredSettings('{"about":"א"}')).toEqual({ ...EMPTY_BOT_SETTINGS, about: 'א' });
  });
  it('hides business-only products from private customers without shifting codes', () => {
    expect(buildSystemPrompt(EMPTY_BOT_SETTINGS, catalog, 'פרטי')).not.toContain('P2 |');
    expect(buildSystemPrompt(EMPTY_BOT_SETTINGS, catalog, 'עסקי')).toContain('P2 | מוצר לעסקים');
  });
  it('adds days across a year end', () => expect(addDays('2026-12-30', 14)).toBe('2027-01-13'));
});
