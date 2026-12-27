'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ActionBtn } from '@/components/ui/RowActions';
import { IconEdit } from '@/components/icons';
import { BRAND } from '@/constants/theme';
import { layerShortName } from '@/lib/recipe-layers';
import type { RawMaterial, Recipe } from '@/types/database';
import IngredientList from './IngredientList';

/** The recipes a cake is made of, each opening in place under the cake. */
export default function RecipeLayers({
  parent, recipesById, parentsOf, materials, openIds, onToggle, onEditRecipe, onNewLayer, onEditMaterial, onChanged, onSeparated,
}: {
  parent: Recipe;
  recipesById: Map<string, Recipe>;
  parentsOf: Map<string, Recipe[]>;
  materials: RawMaterial[];
  /** Open rows; a layer's key is `<cake id>:<layer id>`. */
  openIds: Set<string>;
  onToggle: (key: string) => void;
  onEditRecipe: (r: Recipe) => void;
  onNewLayer: (parent: Recipe) => void;
  onEditMaterial: (id: string) => void;
  onChanged: () => Promise<unknown>;
  /** A shared layer became this cake's own copy (id of the copy). */
  onSeparated: (id: string) => Promise<unknown>;
}) {
  const [separating, setSeparating] = useState<string | null>(null);
  const layers = parent.שכבות ?? [];

  const separate = async (layerId: string) => {
    setSeparating(layerId);
    try {
      const res = await fetch(`/api/recipes/${layerId}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ בתוך_מתכון_id: parent.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'הפרדת השכבה נכשלה');
      await onSeparated(json.data.id);
      toast.success('נוצר עותק נפרד — עכשיו אפשר לשנות כמויות רק כאן');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'הפרדת השכבה נכשלה');
    } finally {
      setSeparating(null);
    }
  };

  return (
    <div className="mb-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold" style={{ color: BRAND.textPrimary }}>
          {layers.length ? 'שכבות' : 'מתכון שמורכב מכמה מתכונים?'}
        </span>
        <div className="flex gap-1.5">
          <button type="button" onClick={() => onNewLayer(parent)}
            className="text-xs px-2.5 py-1 rounded-lg border bg-white hover:bg-[#FAF7F2]" style={{ borderColor: '#E7D2A6', color: '#8B5E34' }}>
            + שכבה חדשה
          </button>
          <button type="button" onClick={() => onEditRecipe(parent)}
            className="text-xs px-2.5 py-1 rounded-lg border bg-white hover:bg-[#FAF7F2]" style={{ borderColor: '#E7D2A6', color: '#8B5E34' }}>
            + ממתכון קיים
          </button>
        </div>
      </div>

      {layers.length > 0 && (
        <div className="rounded-lg overflow-hidden" style={{ border: `1px solid ${BRAND.border}` }}>
          {layers.map(link => {
            const layer = recipesById.get(link.שכבה_id);
            if (!layer) return null;
            const key = `${parent.id}:${layer.id}`;
            const isOpen = openIds.has(key);
            const others = (parentsOf.get(layer.id) ?? []).filter(p => p.id !== parent.id);
            const count = layer.רכיבי_מתכון?.length ?? 0;
            return (
              <div key={layer.id} id={`recipe-${key}`} className="border-b last:border-b-0 scroll-mt-20" style={{ borderColor: '#F0E8DA' }}>
                <button type="button" onClick={() => onToggle(key)} aria-expanded={isOpen}
                  className="w-full flex items-center gap-2 px-3 py-2 text-right text-sm hover:bg-[#FDFBF7] transition-colors">
                  <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} style={{ color: '#8B5E34' }} />
                  <span className="font-medium flex-1 min-w-0 truncate" style={{ color: BRAND.textPrimary }}>{layerShortName(layer.שם_מתכון, parent.שם_מתכון)}</span>
                  {others.length > 0 && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded-full shrink-0" style={{ backgroundColor: '#FBF0E4', color: '#8B5E34' }}>משותפת</span>
                  )}
                  <span className="text-[11px] shrink-0" style={{ color: '#9B7A5A' }}>
                    {count} חומרי גלם{link.כמות_אצוות !== 1 && ` · ×${link.כמות_אצוות}`}
                  </span>
                </button>
                {isOpen && (
                  <div className="px-3 pb-3 pt-1 space-y-2">
                    {others.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-2.5 py-2 rounded-lg" style={{ backgroundColor: '#FBF0E4', color: '#8B5E34', border: '1px solid #EDCF98' }}>
                        <span>השכבה נמצאת גם ב: {others.map(p => p.שם_מתכון).join(', ')}. שינוי בכמויות כאן ישנה גם שם.</span>
                        <Button size="sm" variant="outline" onClick={() => void separate(layer.id)} loading={separating === layer.id}>
                          עותק נפרד למתכון הזה
                        </Button>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <LayerAmount parentId={parent.id} layerId={layer.id} amount={link.כמות_אצוות} onSaved={onChanged} />
                      <ActionBtn title="עריכת השכבה — שם, הוספת והסרת חומרי גלם" onClick={() => onEditRecipe(layer)} icon={<IconEdit className="w-4 h-4" />} />
                    </div>
                    <IngredientList recipe={layer} title="חומרי גלם בשכבה" materials={materials} onEditMaterial={onEditMaterial} onSaved={onChanged} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** How much of the layer's recipe goes into the cake, editable in place. */
function LayerAmount({ parentId, layerId, amount, onSaved }: {
  parentId: string; layerId: string; amount: number; onSaved: () => Promise<unknown>;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = value !== null && Number(value) !== amount;

  const save = async () => {
    if (!(Number(value) > 0)) { toast.error('הכמות חייבת להיות גדולה מאפס'); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/recipes/${parentId}/quantities`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ שכבות: [{ שכבה_id: layerId, כמות_אצוות: Number(value) }] }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'שמירת הכמות נכשלה');
      await onSaved();
      setValue(null);
      toast.success('הכמות עודכנה');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שמירת הכמות נכשלה');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: '#6B4A2D' }}>
      <label className="flex items-center gap-2" title="1 = הכמויות שלמטה כמו שהן, 0.5 = חצי מהן">
        כמה מהשכבה נכנס למתכון (1 = הכול)
        <input type="number" min={0} step="any" value={value ?? String(amount)} disabled={saving}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && changed && !saving) void save(); }}
          className="w-16 px-2 py-1 rounded-md border border-[#E8DED2] bg-white tabular-nums text-center focus:outline-none focus:border-[#C9A46A]" />
      </label>
      {changed && <Button size="sm" onClick={() => void save()} loading={saving}>שמירה</Button>}
    </div>
  );
}
