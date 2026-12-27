'use client';

import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

export type LayerScope = 'here' | 'all';

/** Asked when a changed layer is used elsewhere too. Only this recipe is the default. */
export default function LayerScopeModal({ others, cakeName, saving, onChoose, onClose }: {
  /** Names of the other recipes/products using the layer; null = closed. */
  others: string[] | null;
  cakeName: string;
  saving: boolean;
  onChoose: (scope: LayerScope) => void;
  onClose: () => void;
}) {
  return (
    <Modal open={!!others} onClose={onClose} title="איפה לשמור את השינוי?" size="md">
      <div className="space-y-4" dir="rtl">
        <p className="text-sm" style={{ color: '#6B4A2D' }}>
          השינוי יישמר רק ב<strong style={{ color: '#2B1A10' }}>{cakeName}</strong>.
        </p>
        <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: '#FAF7F0', color: '#6B4A2D', border: '1px solid #E8DED2' }}>
          השכבה הזו נמצאת גם ב: {others?.join(', ')}. אם השינוי צריך לחול גם שם, אפשר לעדכן בכולם.
        </p>
        <div className="flex flex-wrap gap-3 justify-end">
          <Button variant="outline" onClick={() => onChoose('all')} disabled={saving}>לעדכן בכולם</Button>
          <Button onClick={() => onChoose('here')} loading={saving} autoFocus>לשמור רק כאן</Button>
        </div>
      </div>
    </Modal>
  );
}
