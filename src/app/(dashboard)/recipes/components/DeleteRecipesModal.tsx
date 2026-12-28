'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import type { Recipe } from '@/types/database';
import { postBulk, RecipeNames } from './BulkRecipeBar';

/** Deletes one or more recipes, after showing what else is affected. */
export default function DeleteRecipesModal({ recipes, onClose, onDone }: {
  /** Empty = closed. */
  recipes: Recipe[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const [preview, setPreview] = useState<{ costProducts: string[]; freeLayers: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withLayers, setWithLayers] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const key = recipes.map(r => r.id).join(',');

  useEffect(() => {
    if (!key) return;
    let current = true;
    setPreview(null); setError(null); setWithLayers(false);
    postBulk({ action: 'delete_preview', ids: key.split(',') })
      .then(p => { if (current) setPreview(p); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [key]);

  const remove = async () => {
    setDeleting(true);
    try {
      const { count } = await postBulk({ action: 'delete', ids: recipes.map(r => r.id), כולל_שכבות: withLayers });
      await onDone();
      toast.success(count === 1 ? 'המתכון נמחק' : `${count} מתכונים נמחקו`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'המחיקה נכשלה');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal open={recipes.length > 0} onClose={() => { if (!deleting) onClose(); }} title={recipes.length === 1 ? 'מחיקת מתכון' : `מחיקת ${recipes.length} מתכונים`} size="md">
      <div className="space-y-4" dir="rtl">
        <RecipeNames recipes={recipes} />
        {!preview && !error && <p className="text-xs" style={{ color: '#8A7664' }}>בודק איפה המתכונים בשימוש…</p>}
        {error && <p className="text-sm" style={{ color: '#A0362C' }}>{error}</p>}
        {!!preview?.costProducts.length && (
          <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: '#FEE2E2', color: '#A0362C' }}>
            ⚠ בשימוש בטבלת העלויות: {preview.costProducts.join(', ')}. אחרי המחיקה העלות שלהם לא תחושב לפי מתכון.
          </p>
        )}
        {!!preview?.freeLayers && (
          <label className="flex items-start gap-2 text-sm cursor-pointer" style={{ color: '#6B4A2D' }}>
            <input type="checkbox" className="mt-1" checked={withLayers} onChange={e => setWithLayers(e.target.checked)} />
            <span>למחוק גם {preview.freeLayers} שכבות שלא נמצאות בשום מתכון או מוצר אחר. בלי הסימון הן יופיעו ברשימת המתכונים הבודדים.</span>
          </label>
        )}
        <p className="text-sm" style={{ color: '#6B4A2D' }}>אי אפשר לבטל מחיקה.</p>
        <div className="flex gap-3 justify-end">
          <Button variant="outline" onClick={onClose} disabled={deleting}>ביטול</Button>
          <button type="button" onClick={() => void remove()} disabled={!preview || deleting}
            className="px-4 py-2 text-sm font-medium rounded-xl text-white disabled:opacity-50" style={{ backgroundColor: '#DC2626' }}>
            {deleting ? '...' : 'מחיקה'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
