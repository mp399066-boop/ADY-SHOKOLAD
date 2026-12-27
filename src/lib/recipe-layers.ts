// Recipe inside a recipe (migration 079): a cake is made of layers, each a
// recipe of its own. One level only — a layer never has layers.
//
// Pure functions, shared by the recipes page, production, costs and the
// raw-materials summary, so all of them count a cake's ingredients the same way.

/** One layer of a recipe: `כמות_אצוות` batches of שכבה_id go into one batch of the parent. */
export interface RecipeLayer {
  שכבה_id: string;
  כמות_אצוות: number;
}

export interface IngredientLine {
  חומר_גלם_id: string;
  כמות_נדרשת: number;
  יחידת_מידה: string;
}

interface LayeredRecipe<I> {
  id: string;
  שם_מתכון?: string;
  שכבות?: RecipeLayer[];
  רכיבי_מתכון?: I[] | null;
}

/** An ingredient line together with the layer it came from (null = the recipe itself). */
export type ExpandedLine<I> = I & { שכבה: string | null };

/** Everything one batch of the recipe needs: its own ingredients + those of its layers. */
export function expandIngredients<I extends { כמות_נדרשת: number }>(
  recipe: LayeredRecipe<I>,
  byId: Map<string, LayeredRecipe<I>>,
): ExpandedLine<I>[] {
  const out: ExpandedLine<I>[] = (recipe.רכיבי_מתכון ?? []).map(i => ({ ...i, שכבה: null }));
  for (const link of recipe.שכבות ?? []) {
    const layer = byId.get(link.שכבה_id);
    if (!layer) continue;
    for (const i of layer.רכיבי_מתכון ?? []) {
      out.push({ ...i, כמות_נדרשת: (Number(i.כמות_נדרשת) || 0) * link.כמות_אצוות, שכבה: layer.שם_מתכון ?? null });
    }
  }
  return out;
}

/**
 * One line per raw material: the same chocolate in three layers is one demand
 * on the stock. Lines in different units stay apart (they can't be summed).
 */
export function sumByMaterial<I extends IngredientLine>(lines: I[]): I[] {
  const byKey = new Map<string, I>();
  lines.forEach((l, n) => {
    const key = l.חומר_גלם_id ? `${l.חומר_גלם_id}|${l.יחידת_מידה}` : `none|${n}`;
    const prev = byKey.get(key);
    const qty = Number(l.כמות_נדרשת) || 0;
    // Rounded so 0.1 + 0.2 doesn't come out as "more than the 0.3 in stock".
    byKey.set(key, { ...(prev ?? l), כמות_נדרשת: Math.round(((prev?.כמות_נדרשת ?? 0) + qty) * 1e6) / 1e6 });
  });
  return [...byKey.values()];
}

const SEP = ' – ';

/** Name of a layer copied for one cake: "קרמו – עוגת לוג". A copy of a copy doesn't pile up suffixes. */
export function layerCopyName(layerName: string, newParentName: string, oldParentName?: string): string {
  return `${layerShortName(layerName, oldParentName)}${SEP}${newParentName}`;
}

/** The layer's name as shown inside its cake, without the cake's name after it. */
export function layerShortName(layerName: string, parentName?: string): string {
  const suffix = parentName ? `${SEP}${parentName}` : '';
  return suffix && layerName.endsWith(suffix) && layerName.length > suffix.length
    ? layerName.slice(0, -suffix.length)
    : layerName;
}
