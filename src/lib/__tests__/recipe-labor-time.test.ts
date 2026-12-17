import { describe, it, expect } from 'vitest';
import {
  computeRowCost, rowRecipeParts, formatMinutes,
  type CostInputs, type CostRecipe,
} from '@/lib/product-costs';

const recipe = (id: string, yieldUnits: number, minutes: number | null): CostRecipe => ({
  id, שם_מתכון: id, כמות_תוצר: yieldUnits, יחידת_תפוקה: null,
  production_target_type: null, production_target_id: null,
  זמן_עבודה_דקות: minutes, רכיבי_מתכון: [],
});

// cookies: 120 min per batch of 100; cream: 60 min per 120; disc: no time.
const recipesById = new Map([
  recipe('cookies', 100, 120),
  recipe('cream', 120, 60),
  recipe('disc', 250, null),
].map(r => [r.id, r]));
const rawById = new Map();

const base: CostInputs = {
  מתכון_id: null, מתכונים: [], חומרים_לפי_מתכון: true,
  עלות_חומרים_ידנית: null, זמן_עבודה_דקות: null, יחידות_בזמן_עבודה: 1, עלות_עבודה_ידנית: null,
};
const links = [
  { מתכון_id: 'cookies', יחידות: 100 },
  { מתכון_id: 'cream', יחידות: 120 },
  { מתכון_id: 'disc', יחידות: 250 },
];

describe('work time per recipe', () => {
  it('sums each recipe batch time ÷ the units of this product it makes', () => {
    const cost = computeRowCost({ ...base, מתכונים: links }, recipesById, rawById, 60);
    // 120/100 + 60/120 = 1.2 + 0.5 = 1.7 min per unit → ₪60/h = ₪1.70
    expect(cost.recipeMinutes).toBeCloseTo(1.7);
    expect(cost.extraMinutes).toBe(0);
    expect(cost.labor).toBe(1.7);
    expect(cost.laborSource).toBe('time');
  });

  it('the same recipe gives a bigger share to a product that gets fewer units from a batch', () => {
    const small = computeRowCost({ ...base, מתכונים: [{ מתכון_id: 'cream', יחידות: 120 }] }, recipesById, rawById, 60);
    const large = computeRowCost({ ...base, מתכונים: [{ מתכון_id: 'cream', יחידות: 60 }] }, recipesById, rawById, 60);
    expect(small.labor).toBe(0.5);
    expect(large.labor).toBe(1);
  });

  it('adds the extra time entered on the product itself (assembly, packing)', () => {
    const cost = computeRowCost({ ...base, מתכונים: links, זמן_עבודה_דקות: 30, יחידות_בזמן_עבודה: 10 }, recipesById, rawById, 60);
    // 1.7 + 30/10 = 4.7 min → ₪4.70
    expect(cost.extraMinutes).toBe(3);
    expect(cost.minutesPerUnit).toBeCloseTo(4.7);
    expect(cost.labor).toBe(4.7);
  });

  it('counts recipe time even when materials are entered manually', () => {
    const cost = computeRowCost({ ...base, חומרים_לפי_מתכון: false, עלות_חומרים_ידנית: 2, מתכונים: links }, recipesById, rawById, 60);
    expect(cost.materials).toBe(2);
    expect(cost.labor).toBe(1.7);
  });

  it('without recipe times, the product time works exactly as before', () => {
    const noTimes = new Map([recipe('cookies', 100, null)].map(r => [r.id, r]));
    const cost = computeRowCost({ ...base, מתכונים: [{ מתכון_id: 'cookies', יחידות: 100 }], זמן_עבודה_דקות: 60, יחידות_בזמן_עבודה: 10 }, noTimes, rawById, 50);
    expect(cost.labor).toBe(5);
    expect(cost.recipeMinutes).toBe(0);
  });

  it('no time anywhere → manual labor, and a missing rate is flagged', () => {
    expect(computeRowCost({ ...base, מתכונים: [{ מתכון_id: 'disc', יחידות: 250 }], עלות_עבודה_ידנית: 3 }, recipesById, rawById, 60).laborSource).toBe('manual');
    const noRate = computeRowCost({ ...base, מתכונים: links, עלות_עבודה_ידנית: 3 }, recipesById, rawById, null);
    expect(noRate.laborNeedsRate).toBe(true);
    expect(noRate.labor).toBe(3);
  });

  it('exposes each recipe part\'s minutes per unit', () => {
    const parts = rowRecipeParts({ מתכון_id: null, מתכונים: links }, recipesById, rawById);
    expect(parts.map(p => p.minutesPerUnit)).toEqual([1.2, 0.5, 0]);
  });

  it('formats sub-minute shares with 2 decimals', () => {
    expect(formatMinutes(0.04)).toBe('0.04 דק׳');
    expect(formatMinutes(90)).toBe('1:30 ש׳');
  });
});
