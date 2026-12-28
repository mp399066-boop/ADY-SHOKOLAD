import { describe, expect, it } from 'vitest';
import { canonicalCategory } from '@/lib/expense-category';
import { NO_VAT_CATEGORIES } from '@/lib/finance';
import { guessMapping, parseRows } from '@/lib/finance-import-parse';

describe('canonicalCategory', () => {
  it.each([
    ['1320 - קניות סחורה בארץ', 'קניות סחורה בארץ'],
    ['3590 - חשמל 100%', 'חשמל'],
    ['חשמל 100%', 'חשמל'],
    ['3511 - שכר עבודה', 'משכורות ועובדים'],
    ['שכר עבודה', 'משכורות ועובדים'],
    ['  משרדיות ', 'משרדיות'],
    ['3540 - ייעוץ עיסקי', 'ייעוץ עיסקי'],
    ['3540 - שירותים מקצועיים', 'שירותים מקצועיים'],
    ['100%', '100%'],
    ['3511', '3511'],
    ['', ''],
  ])('%s → %s', (from, to) => expect(canonicalCategory(from)).toBe(to));
});

it('import: salaries join the existing category without VAT; blank uses the default', () => {
  const rows = parseRows([['31/07/2026', 10394, '3511 - שכר עבודה'], ['31/07/2026', 118, '']], 2, {
    mapping: guessMapping(['תאריך', 'סכום', 'קטגוריה']), defaultCategory: 'אחר', assumeVatIncluded: true, noVatCategories: NO_VAT_CATEGORIES,
  });
  expect(rows[0].data).toMatchObject({ קטגוריה: 'משכורות ועובדים', סכום: 10394, מעמ: 0 });
  expect(rows[1].data).toMatchObject({ קטגוריה: 'אחר', מעמ: 18 });
});
