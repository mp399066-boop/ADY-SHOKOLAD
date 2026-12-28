import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

// ── A small in-memory Supabase: enough for the recipe and production routes ──
type Row = Record<string, any>;
const db = vi.hoisted(() => ({
  t: {} as Record<string, Record<string, any>[]>,
  failInsert: null as string | null,
  failUpdate: null as string | null,
  missing: new Set<string>(),
  seq: 0,
}));

vi.mock('@/lib/auth/requireAuthorizedUser', () => ({
  requireManagementUser: async () => ({ email: 'a@example.com' }),
  unauthorizedResponse: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/inventory-movements', () => ({
  recordStockMovement: async (_: unknown, m: Row) => { (db.t['תנועות'] ??= []).push(m); },
}));
vi.mock('@/lib/supabase/server', () => {
  const newId = () => `00000000-0000-4000-9000-${String(++db.seq).padStart(12, '0')}`;
  const embed = (table: string, r: Row): Row => table === 'מתכונים'
    ? { ...r, רכיבי_מתכון: db.t['רכיבי_מתכון'].filter(i => i.מתכון_id === r.id)
        .map(i => ({ ...i, מלאי_חומרי_גלם: db.t['מלאי_חומרי_גלם'].find(m => m.id === i.חומר_גלם_id) ?? null })) }
    : { ...r };
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op = 'select', payload: Row | Row[] = {}, conflict: string[] = [], one: '' | 'single' | 'maybe' = '';
    const run = () => {
      if (db.missing.has(table)) return { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } };
      const rows = (db.t[table] ??= []);
      const hit = (r: Row) => filters.every(f => f(r));
      let out: Row[] = [];
      if (op === 'insert' || op === 'upsert') {
        if (db.failInsert === table) return { data: null, error: { code: 'XX000', message: 'boom' } };
        for (const p of [payload].flat()) {
          const old = op === 'upsert' ? rows.find(r => conflict.every(c => r[c] === p[c])) : undefined;
          if (old) { Object.assign(old, p); out.push(old); }
          else { const r = { id: newId(), ...p }; rows.push(r); out.push(r); }
        }
      } else if (op === 'update') {
        if (db.failUpdate === table) return { data: null, error: { code: 'XX000', message: 'boom' } };
        out = rows.filter(hit); out.forEach(r => Object.assign(r, payload));
      } else if (op === 'delete') {
        out = rows.filter(hit);
        db.t[table] = rows.filter(r => !out.includes(r));
        if (table === 'מתכונים') for (const child of ['רכיבי_מתכון', 'שכבות_מתכון']) {
          db.t[child] = db.t[child].filter(c => !out.some(r => r.id === c.מתכון_id));
        }
      } else out = rows.filter(hit);
      const data = out.map(r => embed(table, r));
      if (one) return data.length || one === 'maybe' ? { data: data[0] ?? null, error: null } : { data: null, error: { code: 'PGRST116' } };
      return { data, error: null };
    };
    const q: Row = {
      select: () => q, order: () => q, range: () => q, limit: () => q,
      eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return q; },
      not: (c: string, _o: string, v: string) => { const ids = v.slice(1, -1).split(','); filters.push(r => !ids.includes(r[c])); return q; },
      insert: (p: Row) => { op = 'insert'; payload = p; return q; },
      upsert: (p: Row, o: { onConflict: string }) => { op = 'upsert'; payload = p; conflict = o.onConflict.split(','); return q; },
      update: (p: Row) => { op = 'update'; payload = p; return q; },
      delete: () => { op = 'delete'; return q; },
      single: () => { one = 'single'; return q; },
      maybeSingle: () => { one = 'maybe'; return q; },
      then: (ok: (v: unknown) => void, bad: (e: unknown) => void) => { try { ok(run()); } catch (e) { bad(e); } },
    };
    return q;
  };
  return { createAdminClient: () => ({ from }) };
});

import { GET, POST } from '@/app/api/recipes/route';
import { PUT } from '@/app/api/recipes/[id]/route';
import { POST as DUPLICATE } from '@/app/api/recipes/[id]/duplicate/route';
import { PATCH as QUANTITIES } from '@/app/api/recipes/[id]/quantities/route';
import { POST as BULK } from '@/app/api/recipes/bulk/route';
import { POST as PRODUCE } from '@/app/api/production/route';
import { expandIngredients, layerCopyName, layerShortName, sumByMaterial } from '@/lib/recipe-layers';
import { computeRowCost, type CostInputs, type CostRawMaterial, type CostRecipe } from '@/lib/product-costs';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CAKE = uid(1), TORTE = uid(2), CREAM = uid(3), LOG = uid(4), CHOC = uid(11), FLOUR = uid(12), BOARD = uid(13), PRODUCT = uid(21);
const ing = (n: number, recipe: string, material: string, qty: number, unit = 'גרם') =>
  ({ id: uid(n), מתכון_id: recipe, חומר_גלם_id: material, כמות_נדרשת: qty, יחידת_מידה: unit });
const recipe = (id: string, name: string, extra: Row = {}) =>
  ({ id, שם_מתכון: name, כמות_תוצר: 1, הערות: null, מוצר_id: null, production_target_type: 'sale_product', production_target_id: null, ...extra });
const link = (n: number, parent: string, layer: string, amount: number, order: number) =>
  ({ id: uid(n), מתכון_id: parent, שכבה_id: layer, כמות_אצוות: amount, סדר: order });

beforeEach(() => {
  db.failInsert = null; db.failUpdate = null; db.missing = new Set(); db.seq = 0;
  db.t = {
    מתכונים: [
      recipe(CAKE, 'ויטרינה', { production_target_id: PRODUCT, מוצר_id: PRODUCT, מזהה_לובהבל: 'X1' }),
      recipe(TORTE, 'טורט', { זמן_עבודה_דקות: 30 }), recipe(CREAM, 'קרמו'), recipe(LOG, 'לוג'),
    ],
    רכיבי_מתכון: [ing(31, CAKE, BOARD, 1, 'יחידה'), ing(32, TORTE, CHOC, 100), ing(33, TORTE, FLOUR, 200), ing(34, CREAM, CHOC, 300)],
    שכבות_מתכון: [link(41, CAKE, TORTE, 1, 0), link(42, CAKE, CREAM, 0.5, 1)],
    מלאי_חומרי_גלם: [
      { id: CHOC, שם_חומר_גלם: 'שוקולד', כמות_במלאי: 1000, יחידת_מידה: 'גרם' },
      { id: FLOUR, שם_חומר_גלם: 'קמח', כמות_במלאי: 1000, יחידת_מידה: 'גרם' },
      { id: BOARD, שם_חומר_גלם: 'תחתית', כמות_במלאי: 10, יחידת_מידה: 'יחידה' },
    ],
    מוצרים_למכירה: [{ id: PRODUCT, שם_מוצר: 'עוגת ויטרינה', כמות_במלאי: 5, פעיל: true }],
  };
});

const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as unknown as NextRequest;
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const layersOf = (id: string) => db.t['שכבות_מתכון'].filter(l => l.מתכון_id === id);
const named = (name: string) => db.t['מתכונים'].find(r => r.שם_מתכון === name)!;
const linesOf = (id: string) => db.t['רכיבי_מתכון'].filter(i => i.מתכון_id === id);
const stock = (id: string) => db.t['מלאי_חומרי_גלם'].find(m => m.id === id)!.כמות_במלאי;

describe('layer helpers', () => {
  it('adds layer ingredients × batches and sums the same material once', () => {
    const byId = new Map([
      ['t', { id: 't', שם_מתכון: 'טורט', רכיבי_מתכון: [{ חומר_גלם_id: 'c', כמות_נדרשת: 0.1, יחידת_מידה: 'ק"ג' }] }],
      ['k', { id: 'k', שם_מתכון: 'קרמו', רכיבי_מתכון: [{ חומר_גלם_id: 'c', כמות_נדרשת: 0.4, יחידת_מידה: 'ק"ג' }, { חומר_גלם_id: 'c', כמות_נדרשת: 5, יחידת_מידה: 'גרם' }] }],
    ]);
    const lines = expandIngredients({ id: 'cake', רכיבי_מתכון: [], שכבות: [{ שכבה_id: 't', כמות_אצוות: 1 }, { שכבה_id: 'k', כמות_אצוות: 0.5 }] }, byId);
    expect(lines.map(l => l.שכבה)).toEqual(['טורט', 'קרמו', 'קרמו']);
    expect(sumByMaterial(lines).map(l => [l.כמות_נדרשת, l.יחידת_מידה])).toEqual([[0.3, 'ק"ג'], [2.5, 'גרם']]);
  });
  it('names copies after the new cake without piling up suffixes', () => {
    expect(layerCopyName('קרמו', 'לוג')).toBe('קרמו – לוג');
    expect(layerCopyName('קרמו – לוג', 'מיני', 'לוג')).toBe('קרמו – מיני');
    expect(layerShortName('קרמו – לוג', 'לוג')).toBe('קרמו');
  });
});

describe('cost of a cake', () => {
  const raw = new Map<string, CostRawMaterial>([['c', { id: 'c', שם_חומר_גלם: 'שוקולד', יחידת_מידה: 'ק"ג', מחיר_ליחידה: 50, תאריך_עדכון: null }]]);
  const r = (id: string, grams: number, minutes: number | null, extra: Partial<CostRecipe> = {}): CostRecipe => ({
    id, שם_מתכון: id, כמות_תוצר: 1, יחידת_תפוקה: null, production_target_type: null, production_target_id: null, זמן_עבודה_דקות: minutes,
    רכיבי_מתכון: grams ? [{ חומר_גלם_id: 'c', כמות_נדרשת: grams, יחידת_מידה: 'גרם' }] : [], ...extra,
  });
  const recipes = new Map([
    r('torte', 100, 30), r('cream', 300, 20),
    r('cake', 0, 10, { כמות_תוצר: 2, שכבות: [{ שכבה_id: 'torte', כמות_אצוות: 1 }, { שכבה_id: 'cream', כמות_אצוות: 0.5 }] }),
  ].map(x => [x.id, x]));
  it('counts materials and work time of the layers', () => {
    const row: CostInputs = { מתכון_id: 'cake', חומרים_לפי_מתכון: true, עלות_חומרים_ידנית: null, זמן_עבודה_דקות: null, יחידות_בזמן_עבודה: 1, עלות_עבודה_ידנית: null };
    const cost = computeRowCost(row, recipes, raw, 60);
    expect(cost.materials).toBe(6.25); // 250 g × ₪0.05 ÷ 2
    expect(cost.recipeMinutes).toBe(25); // (10 + 30 + 20/2) ÷ 2
    expect(recipes.get('cake')!.זמן_עבודה_דקות).toBe(10); // the recipe's own time isn't overwritten
  });
});

describe('recipes API', () => {
  it('returns layers, and still works before the migration', async () => {
    const json = await (await GET()).json();
    expect(json.data.find((r: Row) => r.id === CAKE).שכבות).toEqual([{ שכבה_id: TORTE, כמות_אצוות: 1 }, { שכבה_id: CREAM, כמות_אצוות: 0.5 }]);
    db.missing.add('שכבות_מתכון');
    expect(await (await GET()).json()).toMatchObject({ layersReady: false });
  });

  it('duplicates a cake with its own copies of every layer', async () => {
    const res = await DUPLICATE(req({ שם_מתכון: 'לוג חדש' }), at(CAKE));
    expect(res.status).toBe(201);
    const { data: { id } } = await res.json();
    const copy = named('לוג חדש');
    expect(copy).toMatchObject({ id, מוצר_id: null });
    expect(copy.מזהה_לובהבל).toBeUndefined();
    expect(copy.production_target_id).toBeUndefined();
    expect(layersOf(id).map(l => l.כמות_אצוות)).toEqual([1, 0.5]);
    const cream = named('קרמו – לוג חדש');
    expect(layersOf(id)[1].שכבה_id).toBe(cream.id);
    expect(named('טורט – לוג חדש').זמן_עבודה_דקות).toBe(30);
    // Changing the copy leaves the original alone.
    const line = linesOf(cream.id)[0];
    expect((await QUANTITIES(req({ רכיבים: [{ id: line.id, כמות_נדרשת: 700 }] }), at(cream.id))).status).toBe(200);
    expect(linesOf(cream.id)[0].כמות_נדרשת).toBe(700);
    expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(300);
  });

  it('leaves nothing behind when a copy fails half-way', async () => {
    db.failInsert = 'שכבות_מתכון';
    expect((await DUPLICATE(req({ שם_מתכון: 'לוג חדש' }), at(CAKE))).status).toBe(500);
    expect(db.t['מתכונים']).toHaveLength(4);
    expect(db.t['רכיבי_מתכון']).toHaveLength(4);
  });

  describe('editing a layer that is used elsewhere', () => {
    const edit = (qty: number, extra: Row = {}) =>
      QUANTITIES(req({ רכיבים: [{ id: uid(34), כמות_נדרשת: qty }], בתוך_מתכון_id: LOG, ...extra }), at(CREAM));
    beforeEach(() => {
      db.t['שכבות_מתכון'].push(link(43, LOG, CREAM, 2, 0));
      db.t['עלויות_מוצרים'] = [
        { id: uid(51), שם: 'לוג', סוג_יעד: null, יעד_id: null, מתכון_id: CREAM },
        { id: uid(52), שם: 'אופרה', סוג_יעד: null, יעד_id: null, מתכון_id: CREAM },
      ];
      db.t['מתכוני_עלות'] = [{ id: uid(61), עלות_id: uid(51), מתכון_id: CREAM }, { id: uid(62), עלות_id: uid(52), מתכון_id: CREAM }];
    });

    it('asks first, and changes nothing until answered', async () => {
      const res = await edit(999);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'layer_shared', others: ['ויטרינה', 'אופרה'] });
      expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(300);
      expect(db.t['מתכונים']).toHaveLength(4);
    });
    it('here: only this cake — and its own cost row — get the change', async () => {
      const { id } = await (await edit(999, { היקף: 'here' })).json();
      expect(id).not.toBe(CREAM);
      expect(linesOf(id)[0].כמות_נדרשת).toBe(999);
      expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(300);
      expect(layersOf(LOG)).toMatchObject([{ שכבה_id: id, כמות_אצוות: 2 }]);
      expect(layersOf(CAKE)[1].שכבה_id).toBe(CREAM);
      expect(db.t['מתכוני_עלות'].map(l => l.מתכון_id)).toEqual([id, CREAM]);
      expect(db.t['עלויות_מוצרים'].map(l => l.מתכון_id)).toEqual([id, CREAM]);
      // The copy is this cake's alone now: the next change just saves.
      const again = await QUANTITIES(req({ רכיבים: [{ id: linesOf(id)[0].id, כמות_נדרשת: 5 }], בתוך_מתכון_id: LOG }), at(id));
      expect(again.status).toBe(200);
      expect(db.t['מתכונים']).toHaveLength(5);
      expect((await edit(1, { היקף: 'here' })).status).toBe(409); // stale second click
    });
    it('all: the layer itself changes, no copy is made', async () => {
      expect((await edit(999, { היקף: 'all' })).status).toBe(200);
      expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(999);
      expect(db.t['מתכונים']).toHaveLength(4);
    });
    it('a failed separation leaves everything as it was', async () => {
      for (const table of ['שכבות_מתכון', 'מתכוני_עלות']) {
        db.failUpdate = table;
        expect((await edit(999, { היקף: 'here' })).status).toBe(500);
      }
      db.failUpdate = null;
      expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(300);
      expect(db.t['מתכוני_עלות'].map(l => l.מתכון_id)).toEqual([CREAM, CREAM]);
    });
    it('full edit follows the same rule', async () => {
      const put = (extra: Row) => PUT(req({ שם_מתכון: 'קרמו', כמות_תוצר: 1, הערות: '', בתוך_מתכון_id: LOG,
        רכיבים: [{ id: uid(34), חומר_גלם_id: FLOUR, כמות_נדרשת: 7, יחידת_מידה: 'גרם' }], ...extra }), at(CREAM));
      expect((await put({})).status).toBe(409);
      const { id } = await (await put({ היקף: 'here' })).json();
      expect(linesOf(id)).toMatchObject([{ חומר_גלם_id: FLOUR, כמות_נדרשת: 7 }]);
      expect(linesOf(CREAM)).toMatchObject([{ חומר_גלם_id: CHOC, כמות_נדרשת: 300 }]);
      expect(named('קרמו – לוג').id).toBe(id);
    });
  });

  it('quantities: rejects zero and another recipe’s line', async () => {
    expect((await QUANTITIES(req({ רכיבים: [{ id: uid(32), כמות_נדרשת: 0 }] }), at(TORTE))).status).toBe(400);
    expect((await QUANTITIES(req({ רכיבים: [{ id: uid(34), כמות_נדרשת: 5 }] }), at(TORTE))).status).toBe(409);
    expect(linesOf(CREAM)[0].כמות_נדרשת).toBe(300);
    expect((await QUANTITIES(req({ שכבות: [{ שכבה_id: CREAM, כמות_אצוות: 0.75 }] }), at(CAKE))).status).toBe(200);
    expect(layersOf(CAKE)[1].כמות_אצוות).toBe(0.75);
  });

  const body = (extra: Row = {}) => ({ שם_מתכון: 'x', כמות_תוצר: 1, הערות: '', רכיבים: [], ...extra });
  it('refuses layers that would nest, repeat or loop', async () => {
    const put = async (id: string, layer: string[]) =>
      (await PUT(req(body({ שכבות: layer.map(l => ({ שכבה_id: l, כמות_אצוות: 1 })) })), at(id))).status;
    expect(await put(LOG, [LOG])).toBe(400);
    expect(await put(LOG, [CAKE])).toBe(400);      // a cake inside a cake
    expect(await put(TORTE, [CREAM])).toBe(400);   // layers for something that is a layer
    expect(await put(LOG, [CREAM, CREAM])).toBe(400);
    expect(await put(LOG, [CREAM, TORTE])).toBe(200);
    expect(layersOf(LOG)).toHaveLength(2);
    expect(await put(LOG, [TORTE])).toBe(200);
    expect(layersOf(LOG).map(l => l.שכבה_id)).toEqual([TORTE]);
  });

  it('PUT without layers leaves them as they are', async () => {
    expect((await PUT(req(body()), at(CAKE))).status).toBe(200);
    expect(layersOf(CAKE)).toHaveLength(2);
  });

  it('creates a layer inside a cake, last in order, and links a product for production', async () => {
    expect((await POST(req(body({ שם_מתכון: 'קראנץ', הורה_id: CAKE })))).status).toBe(201);
    expect(layersOf(CAKE)[2]).toMatchObject({ שכבה_id: named('קראנץ').id, כמות_אצוות: 1, סדר: 2 });
    expect((await POST(req(body({ הורה_id: TORTE })))).status).toBe(400);
    expect((await POST(req(body({ שם_מתכון: 'עם מוצר', מוצר_id: PRODUCT })))).status).toBe(201);
    expect(named('עם מוצר').production_target_id).toBe(PRODUCT);
    db.missing.add('שכבות_מתכון');
    expect((await POST(req(body({ שם_מתכון: 'ישן', מוצר_id: '' })))).status).toBe(201);
    expect((await POST(req(body({ הורה_id: CAKE })))).status).toBe(400);
  });
});

describe('producing a cake', () => {
  it('deducts the layers’ raw materials, each once for the full amount', async () => {
    expect((await PRODUCE(req({ מתכון_id: CAKE, כמות_שיוצרה: 2 }))).status).toBe(201);
    expect([stock(CHOC), stock(FLOUR), stock(BOARD)]).toEqual([500, 600, 8]); // chocolate: (100 + 300/2) × 2
    expect(db.t['תנועות'].filter(m => m.itemId === CHOC)).toHaveLength(1);
    expect(db.t['מוצרים_למכירה'][0].כמות_במלאי).toBe(7);
  });
  it('refuses when the layers together need more than there is', async () => {
    db.t['מלאי_חומרי_גלם'][0].כמות_במלאי = 200; // enough for each layer, not for both
    expect((await PRODUCE(req({ מתכון_id: CAKE, כמות_שיוצרה: 1 }))).status).toBe(422);
    expect(stock(FLOUR)).toBe(1000);
  });
});

describe('bulk actions', () => {
  const bulk = async (body: Row) => { const res = await BULK(req(body)); return { status: res.status, json: await res.json() }; };
  beforeEach(() => {
    db.t['עלויות_מוצרים'] = [{ id: uid(51), שם: 'ויטרינה' }, { id: uid(52), שם: 'אופרה' }];
    db.t['מתכוני_עלות'] = [{ id: uid(61), עלות_id: uid(51), מתכון_id: CAKE }, { id: uid(62), עלות_id: uid(52), מתכון_id: CREAM }];
  });

  it('preview names the cost products and counts only layers nothing else uses', async () => {
    const { json } = await bulk({ action: 'delete_preview', ids: [CAKE, LOG] });
    expect(json).toEqual({ costProducts: ['ויטרינה'], freeLayers: 1 }); // קרמו is on /costs
    expect(db.t['מתכונים']).toHaveLength(4);
  });
  it('deletes the selected recipes, keeping their layers unless asked', async () => {
    expect((await bulk({ action: 'delete', ids: [CAKE, LOG] })).json.count).toBe(2);
    expect(db.t['מתכונים'].map(r => r.id)).toEqual([TORTE, CREAM]);
  });
  it('with layers: a layer used elsewhere survives', async () => {
    await bulk({ action: 'delete', ids: [CAKE], כולל_שכבות: true });
    expect(db.t['מתכונים'].map(r => r.id)).toEqual([CREAM, LOG]);
  });
  it('refuses to delete a layer of a recipe that stays', async () => {
    expect((await bulk({ action: 'delete', ids: [LOG, TORTE] })).status).toBe(409);
    expect(db.t['מתכונים']).toHaveLength(4);
  });
  it('scales own ingredients and layer amounts, not the shared layers', async () => {
    expect((await bulk({ action: 'scale', ids: [CAKE], מכפיל: 2 })).status).toBe(200);
    expect(linesOf(CAKE)[0].כמות_נדרשת).toBe(2);
    expect(layersOf(CAKE).map(l => l.כמות_אצוות)).toEqual([2, 1]);
    expect(linesOf(TORTE)[0].כמות_נדרשת).toBe(100);
  });
  it('scale refuses a factor that would zero a quantity', async () => {
    expect((await bulk({ action: 'scale', ids: [CAKE], מכפיל: 0.0001 })).status).toBe(400);
    expect(linesOf(CAKE)[0].כמות_נדרשת).toBe(1);
  });
  it('sets the yield, and rejects bad input', async () => {
    await bulk({ action: 'set_yield', ids: [TORTE, CREAM], כמות_תוצר: 12 });
    expect(db.t['מתכונים'].map(r => r.כמות_תוצר)).toEqual([1, 12, 12, 1]);
    for (const b of [{ action: 'delete', ids: [] }, { action: 'set_yield', ids: [TORTE], כמות_תוצר: 0 }, { action: 'x', ids: [TORTE] }]) {
      expect((await bulk(b)).status).toBe(400);
    }
  });
});
