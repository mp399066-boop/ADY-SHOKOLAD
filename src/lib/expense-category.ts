// One name per expense category. The bookkeeping export writes the same category
// with an account number in front ("3680 - משרדיות") and sometimes with the
// recognised share after it ("חשמל 100%"), which split one category into several.

/** Different wording for a category that already exists in the system. */
const ALIASES: Record<string, string> = {
  'שכר עבודה': 'משכורות ועובדים',
};

export function canonicalCategory(name: string): string {
  const original = name.trim().replace(/\s+/g, ' ');
  const base = original
    .replace(/^\d{3,6}\s*[-\u2013]\s*/, '')
    .replace(/\s*100%$/, '')
    .trim();
  return ALIASES[base] ?? (base || original);
}
