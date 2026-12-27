'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import type { Recipe } from '@/types/database';

/** Copies a cake with all of its layers under a new name. */
export default function DuplicateCakeModal({ source, onClose, onDone }: {
  source: Recipe | null;
  onClose: () => void;
  onDone: (newId: string) => Promise<unknown>;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (source) setName(`${source.שם_מתכון} (עותק)`); }, [source]);

  const save = async () => {
    if (!source || saving) return;
    if (!name.trim()) { toast.error('יש להזין שם למתכון החדש'); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/recipes/${source.id}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ שם_מתכון: name.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'השכפול נכשל');
      await onDone(json.data.id);
      toast.success('המתכון שוכפל עם כל השכבות');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'השכפול נכשל');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={!!source} onClose={onClose} title="שכפול מתכון עם שכבות" size="md">
      <div className="space-y-4" dir="rtl">
        <p className="text-[12px] px-3 py-2 rounded-lg" style={{ backgroundColor: '#FAF7F0', color: '#6B4A2D', border: '1px solid #E8DED2' }}>
          כל {source?.שכבות?.length ?? 0} השכבות של <strong style={{ color: '#2B1A10' }}>{source?.שם_מתכון}</strong> יועתקו עם הכמויות שלהן.
          אחרי השכפול המתכון החדש ייפתח ואפשר לשנות בו כמויות במקום — המקור לא ישתנה.
        </p>
        <Input label="שם המתכון החדש *" value={name} onChange={e => setName(e.target.value)} maxLength={300}
          onKeyDown={e => { if (e.key === 'Enter') void save(); }} />
        <div className="flex gap-3 justify-end pt-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>ביטול</Button>
          <Button onClick={() => void save()} loading={saving}>שכפול</Button>
        </div>
      </div>
    </Modal>
  );
}
