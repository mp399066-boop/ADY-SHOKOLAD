'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { BRAND } from '@/constants/theme';
import type { Recipe } from '@/types/database';

type UpdateAction = 'scale' | 'set_yield';

export async function postBulk(body: object) {
  const res = await fetch('/api/recipes/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'הפעולה נכשלה');
  return json;
}

/** Actions on the recipes ticked in the list. */
export default function BulkRecipeBar({ selected, onClear, onDelete, onCombine, onUpdated }: {
  selected: Recipe[];
  onClear: () => void;
  onDelete: () => void;
  /** Make one recipe out of the selected ones; missing when they can't be layers. */
  onCombine?: () => void;
  onUpdated: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<UpdateAction>('scale');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  if (!selected.length) return null;

  const save = async () => {
    if (saving) return;
    const n = Number(value);
    if (!(n > 0)) { toast.error('יש להזין מספר גדול מאפס'); return; }
    setSaving(true);
    try {
      await postBulk({ action, ids: selected.map(r => r.id), ...(action === 'scale' ? { מכפיל: n } : { כמות_תוצר: n }) });
      await onUpdated();
      setOpen(false);
      toast.success(`${selected.length} מתכונים עודכנו`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'העדכון נכשל');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl bg-white shadow-md" style={{ border: `1px solid ${BRAND.gold}` }}>
        <span className="text-sm font-semibold" style={{ color: BRAND.textPrimary }}>{selected.length} נבחרו</span>
        <button type="button" onClick={onClear} className="text-xs underline" style={{ color: BRAND.textSecondary }}>ביטול בחירה</button>
        <div className="mr-auto flex flex-wrap gap-2">
          {onCombine && <Button size="sm" variant="outline" onClick={onCombine}>חיבור למתכון אחד</Button>}
          <Button size="sm" variant="outline" onClick={() => { setValue(''); setAction('scale'); setOpen(true); }}>עדכון</Button>
          <button type="button" onClick={onDelete}
            className="px-3 py-1.5 text-xs font-medium rounded-lg text-white" style={{ backgroundColor: '#DC2626' }}>
            מחיקה
          </button>
        </div>
      </div>

      <Modal open={open} onClose={() => { if (!saving) setOpen(false); }} title={`עדכון ${selected.length} מתכונים`} size="md">
        <div className="space-y-4" dir="rtl">
          <RecipeNames recipes={selected} />
          <div className="space-y-2 text-sm" style={{ color: BRAND.textPrimary }}>
            {([['scale', 'הכפלת כל הכמויות'], ['set_yield', 'שינוי כמות תוצר (כמה יחידות יוצאות)']] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="bulk-action" checked={action === key} onChange={() => { setAction(key); setValue(''); }} /> {label}
              </label>
            ))}
          </div>
          <Input label={action === 'scale' ? 'להכפיל פי *' : 'כמות תוצר לאצווה *'} type="number" min={0} step="any" value={value}
            onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }} />
          <p className="text-xs" style={{ color: BRAND.textSecondary }}>
            {action === 'scale'
              ? '2 = כמות כפולה, 0.5 = חצי. במתכון עם שכבות משתנה כמה נכנס מכל שכבה — רק במתכון הזה. כמות התוצר לא משתנה, ולכן העלות ליחידה תשתנה.'
              : 'הכמויות של חומרי הגלם לא משתנות, וגם לא מספר היחידות שרשום בטבלת העלויות.'}
          </p>
          <div className="flex gap-3 justify-end pt-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>ביטול</Button>
            <Button onClick={() => void save()} loading={saving}>עדכון</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

export function RecipeNames({ recipes }: { recipes: Recipe[] }) {
  return (
    <ul className="max-h-40 overflow-y-auto text-xs px-3 py-2 rounded-lg space-y-1" style={{ backgroundColor: '#FAF7F0', color: '#6B4A2D', border: `1px solid ${BRAND.border}` }}>
      {recipes.map(r => <li key={r.id}>{r.שם_מתכון}{!!r.שכבות?.length && ` (${r.שכבות.length} שכבות)`}</li>)}
    </ul>
  );
}
