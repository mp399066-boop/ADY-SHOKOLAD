'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/Button';
import { IconEdit } from '@/components/icons';
import { BRAND } from '@/constants/theme';
import LayerScopeModal, { type LayerScope } from './LayerScopeModal';
import type { RawMaterial, Recipe } from '@/types/database';

/** A recipe's raw materials, with the quantities editable in place. */
export default function IngredientList({ recipe, cake, title, materials, onEditMaterial, onSaved }: {
  recipe: Recipe;
  /** Set when the recipe is shown as a layer of this cake. */
  cake?: Recipe;
  title: string;
  materials: RawMaterial[];
  onEditMaterial: (id: string) => void;
  /** Gets the id of the recipe that was changed — a new one when the layer became the cake's own copy. */
  onSaved: (id: string) => Promise<unknown>;
}) {
  // ingredient row id → the text being typed; only rows that were touched.
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const ings = recipe.רכיבי_מתכון ?? [];
  const changed = ings.filter(i => draft[i.id] !== undefined && Number(draft[i.id]) !== Number(i.כמות_נדרשת));

  // The layer is used elsewhere too — ask where the change applies.
  const [others, setOthers] = useState<string[] | null>(null);

  const save = async (scope?: LayerScope) => {
    if (changed.some(i => !(Number(draft[i.id]) > 0))) { toast.error('הכמות חייבת להיות גדולה מאפס'); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/recipes/${recipe.id}/quantities`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          רכיבים: changed.map(i => ({ id: i.id, כמות_נדרשת: Number(draft[i.id]) })),
          ...(cake ? { בתוך_מתכון_id: cake.id, היקף: scope } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (json.code === 'layer_shared') { setOthers(json.others); return; }
      setOthers(null);
      if (!res.ok) throw new Error(json.error || 'שמירת הכמויות נכשלה');
      await onSaved(json.id ?? recipe.id);
      setDraft({});
      toast.success(scope === 'all' ? 'הכמויות עודכנו בכל המתכונים' : scope === 'here' && cake ? `הכמויות עודכנו רק ב${cake.שם_מתכון}` : 'הכמויות עודכנו');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שמירת הכמויות נכשלה');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs font-semibold" style={{ color: BRAND.textPrimary }}>{title}</span>
        <span className="text-[11px] px-1.5 py-0.5 rounded-full font-medium" style={{ backgroundColor: '#F0EAE0', color: '#6B4A2D' }}>
          {ings.length > 0 ? `${ings.length} חומרי גלם` : 'אין חומרי גלם'}
        </span>
      </div>

      {ings.length === 0 && <p className="text-xs italic" style={{ color: '#9B7A5A' }}>הוסיפי חומרי גלם למתכון</p>}
      <div className="space-y-1">
        {ings.map(ing => {
          const mat = materials.find(m => m.id === ing.חומר_גלם_id);
          const name = ing.מלאי_חומרי_גלם?.שם_חומר_גלם || mat?.שם_חומר_גלם || 'דורש שיוך לחומר גלם';
          const unlinked = !ing.חומר_גלם_id;
          const stock = mat ? Number(mat.כמות_במלאי) : null;
          const enough = stock !== null && stock >= ing.כמות_נדרשת;
          return (
            <div key={ing.id} className="flex flex-wrap justify-between items-center gap-x-2 gap-y-1 text-xs p-1.5 rounded"
              style={{ backgroundColor: unlinked ? '#FEF3C7' : '#FAF7F0' }}>
              <span className="inline-flex items-center gap-1" style={{ color: unlinked ? '#92400E' : BRAND.textPrimary }}>
                {unlinked && <span className="ml-1">⚠</span>}
                {name}
                {!unlinked && (
                  <button type="button" onClick={() => onEditMaterial(ing.חומר_גלם_id)}
                    title="עריכת חומר הגלם — יחידה, כמות במלאי, מחיר" aria-label={`עריכת ${name}`}
                    className="p-0.5 rounded transition-colors hover:bg-amber-100" style={{ color: '#B0A090' }}>
                    <IconEdit className="w-3 h-3" />
                  </button>
                )}
              </span>
              <div className="flex items-center gap-2">
                <input type="number" min={0} step="any" aria-label={`כמות ${name}`}
                  value={draft[ing.id] ?? String(ing.כמות_נדרשת)}
                  onChange={e => setDraft(d => ({ ...d, [ing.id]: e.target.value }))}
                  onKeyDown={e => { if (e.key === 'Enter' && changed.length && !saving) void save(); }}
                  disabled={saving}
                  className="w-20 px-2 py-1 rounded-md border border-[#E8DED2] bg-white tabular-nums text-center focus:outline-none focus:border-[#C9A46A]" />
                <span className="min-w-8" style={{ color: '#6B4A2D' }}>{ing.יחידת_מידה}</span>
                {stock !== null && (
                  <span className="text-[11px] px-1.5 py-0.5 rounded-full font-medium" title="כמות במלאי"
                    style={enough ? { backgroundColor: '#E4EEE8', color: '#2A7A4F' } : { backgroundColor: '#FEE2E2', color: '#A0362C' }}>
                    {stock} {mat?.יחידת_מידה}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {changed.length > 0 && (
        <div className="flex items-center justify-end gap-2 mt-2">
          <Button size="sm" variant="outline" onClick={() => setDraft({})} disabled={saving}>ביטול</Button>
          <Button size="sm" onClick={() => void save()} loading={saving}>שמירת כמויות</Button>
        </div>
      )}

      {cake && (
        <LayerScopeModal others={others} cakeName={cake.שם_מתכון} saving={saving}
          onChoose={scope => void save(scope)} onClose={() => { if (!saving) setOthers(null); }} />
      )}
    </div>
  );
}
