'use client';

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronDown, Paperclip, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import {
  EMPTY_BOT_SETTINGS, keepLatest, MAX_CONVERSATION_CHARS, MAX_IMAGES, MAX_IMAGES_CHARS, QUOTE_BOT_FIELDS,
  type QuoteBotSettings, type QuoteDraft,
} from '@/lib/quote-bot';
import { C } from '../../finance/components/shared';
import QuoteEditor, { CustomerPicker, type Customer } from './QuoteEditor';

type Shot = { name: string; data: string };

const areaCls = 'w-full rounded-lg border p-3 text-sm bg-white leading-relaxed focus:outline-none focus:border-[#C9A46A]';

/** Screenshots are shrunk in the browser: readable text, small upload. */
async function shrinkImage(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
}

export default function BotTab({ onQuoteSaved }: { onQuoteSaved: () => void }) {
  const [settings, setSettings] = useState<QuoteBotSettings>(EMPTY_BOT_SETTINGS);
  const [connected, setConnected] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [savingInfo, setSavingInfo] = useState(false);

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [text, setText] = useState('');
  const [shots, setShots] = useState<Shot[]>([]);
  const [working, setWorking] = useState(false);
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/quote-bot/settings')
      .then(r => r.json().then(j => (r.ok ? j : Promise.reject(new Error(j.error)))))
      .then((j: { data: QuoteBotSettings; saved: boolean; connected: boolean }) => {
        setSettings(j.data);
        setConnected(j.connected);
        setInfoOpen(!j.saved);
        setState('ready');
      })
      .catch(() => setState('error'));
  }, []);

  const saveInfo = async () => {
    setSavingInfo(true);
    try {
      const res = await fetch('/api/quote-bot/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'השמירה נכשלה');
      setSettings(json.data as QuoteBotSettings);
      setInfoOpen(false);
      toast.success('המידע נשמר. הבוט ישתמש בו בכל הצעה.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'השמירה נכשלה');
    } finally {
      setSavingInfo(false);
    }
  };

  const addFiles = async (files: File[]) => {
    let nextText = text;
    const nextShots = [...shots];
    for (const f of files) {
      if (f.type.startsWith('image/')) {
        if (nextShots.length >= MAX_IMAGES) { toast.error(`אפשר לצרף עד ${MAX_IMAGES} תמונות`); continue; }
        try {
          const data = await shrinkImage(f);
          if (nextShots.reduce((s, x) => s + x.data.length, data.length) > MAX_IMAGES_CHARS) { toast.error('התמונות כבדות מדי יחד. יש לצרף פחות תמונות.'); continue; }
          nextShots.push({ name: f.name, data });
        } catch {
          toast.error(`לא ניתן לפתוח את התמונה ${f.name}`);
        }
      } else if (f.type === 'text/plain' || /\.txt$/i.test(f.name)) {
        nextText = [nextText.trim(), (await f.text()).replace(/^\uFEFF/, '').trim()].filter(Boolean).join('\n\n');
      } else if (f.type.startsWith('audio/') || f.type.startsWith('video/')) {
        toast.error('הבוט עדיין לא מקבל הקלטות. אפשר להדביק את התמלול של השיחה.');
      } else if (/\.zip$/i.test(f.name)) {
        toast.error('זהו קובץ מכווץ. יש לפתוח אותו ולהעלות את קובץ ה-txt שבתוכו.');
      } else {
        toast.error(`סוג הקובץ ${f.name} לא נתמך. אפשר להעלות קובץ txt או צילומי מסך.`);
      }
    }
    const kept = keepLatest(nextText);
    if (kept.trimmed) toast('השיחה ארוכה מאוד, לכן נשאר רק החלק האחרון שלה. מה שמופיע בתיבה הוא מה שהבוט יקרא.', { duration: 8000 });
    setText(kept.text);
    setShots(nextShots);
  };

  const run = async () => {
    if (!customer) { toast.error('יש לבחור לקוח'); return; }
    if (text.trim().length < 10 && shots.length === 0) { toast.error('יש להדביק שיחה או להעלות קובץ'); return; }
    setWorking(true);
    try {
      const res = await fetch('/api/quote-bot/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: customer.id, text, images: shots.map(s => ({ mediaType: 'image/jpeg', data: s.data })) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'הכנת ההצעה נכשלה, נסו שוב');
      setDraft(json.data as QuoteDraft);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'הכנת ההצעה נכשלה, נסו שוב');
    } finally {
      setWorking(false);
    }
  };

  if (state === 'loading') return <div className="flex justify-center py-16"><LoadingSpinner /></div>;
  if (state === 'error') return <div className="rounded-xl p-4 text-sm" style={{ backgroundColor: C.redBg, color: C.red }}>טעינת הבוט נכשלה. יש לרענן את הדף.</div>;

  return (
    <div className="space-y-4">
      {!connected && (
        <div className="rounded-xl p-4 text-sm" style={{ backgroundColor: C.amberBg, color: C.amber }}>
          הבוט עדיין לא מחובר לשירות הבינה המלאכותית. יש להוסיף ב-Vercel את המפתח ANTHROPIC_API_KEY. את המידע על העסק אפשר למלא כבר עכשיו.
        </div>
      )}

      <section className="rounded-2xl bg-white" style={{ border: `1px solid ${C.border}` }}>
        <button onClick={() => setInfoOpen(o => !o)} aria-expanded={infoOpen} className="w-full min-h-[52px] px-4 py-3 flex items-center gap-3 text-right">
          <span className="min-w-0">
            <span className="block text-sm font-semibold" style={{ color: C.text }}>המידע על העסק</span>
            <span className="block text-xs mt-0.5" style={{ color: C.sub }}>ממלאים פעם אחת. המוצרים, המארזים והמחירון נלקחים מהמערכת לבד.</span>
          </span>
          <ChevronDown size={18} className={`mr-auto shrink-0 transition-transform ${infoOpen ? 'rotate-180' : ''}`} style={{ color: C.sub }} />
        </button>
        {infoOpen && (
          <div className="px-4 pb-4 space-y-3">
            {QUOTE_BOT_FIELDS.map(f => (
              <label key={f.key} className="block text-xs" style={{ color: C.sub }}>{f.label}
                <textarea value={settings[f.key]} onChange={e => setSettings(s => ({ ...s, [f.key]: e.target.value }))}
                  rows={f.key === 'pricing' ? 5 : 3} maxLength={f.max} placeholder={f.placeholder} className={`${areaCls} mt-1`} style={{ borderColor: C.border, color: C.text }} />
              </label>
            ))}
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs" style={{ color: C.sub }}>תוקף ההצעה בימים
                <input type="number" min={1} max={365} value={settings.validDays || ''} onChange={e => setSettings(s => ({ ...s, validDays: Number(e.target.value) }))}
                  className="mt-1 block h-10 w-28 rounded-lg border px-2.5 text-sm bg-white" style={{ borderColor: C.border, color: C.text }} />
              </label>
              <Button className="mr-auto" onClick={saveInfo} loading={savingInfo}>שמירת המידע</Button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-white p-4 space-y-4" style={{ border: `1px solid ${C.border}` }}>
        <CustomerPicker value={customer} onChange={setCustomer} autoFocus={false} />

        <div className="space-y-2">
          <label htmlFor="bot-text" className="block text-sm font-semibold" style={{ color: C.text }}>השיחה עם הלקוח</label>
          <textarea id="bot-text" value={text} onChange={e => setText(e.target.value)} rows={9} maxLength={MAX_CONVERSATION_CHARS}
            placeholder="מדביקים כאן את השיחה, תמלול או סיכום שלה" className={areaCls} style={{ borderColor: C.border, color: C.text }} />
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" multiple accept=".txt,text/plain,image/*" className="hidden" aria-label="העלאת קובץ שיחה"
              onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; addFiles(files); }} />
            <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={working}><Paperclip size={15} />העלאת קובץ או צילומי מסך</Button>
            {shots.map((s, i) => (
              <span key={i} className="inline-flex items-center gap-1 rounded-full pr-3 text-xs max-w-[200px]" style={{ backgroundColor: C.totalBg, color: C.brand }}>
                <span className="truncate">{s.name}</span>
                <button onClick={() => setShots(list => list.filter((_, x) => x !== i))} aria-label={`הסרת ${s.name}`} className="h-9 w-9 shrink-0 inline-flex items-center justify-center"><X size={14} /></button>
              </span>
            ))}
          </div>
          <p className="text-xs leading-relaxed" style={{ color: C.sub }}>
            מוואטסאפ: בתוך השיחה בוחרים ״ייצוא צ׳אט״ ללא מדיה, ומעלים את קובץ ה-txt. השיחה נשלחת לשירות הבינה המלאכותית Claude ואינה נשמרת במערכת.
            טלפונים, מיילים ושם הלקוח מוסתרים בטקסט, אך לא בצילומי מסך.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" onClick={run} loading={working} disabled={!connected}><Sparkles size={16} />הכנת הצעה</Button>
          <span className="text-xs" style={{ color: C.sub }} role="status">
            {working ? 'הבוט קורא את השיחה. זה יכול לקחת עד דקה.' : 'ההצעה תיפתח לבדיקה. שום דבר לא נשלח ללקוח לבד.'}
          </span>
        </div>
      </section>

      {draft && (
        <QuoteEditor
          quote={null}
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={() => { setDraft(null); setText(''); setShots([]); setCustomer(null); onQuoteSaved(); }}
        />
      )}
    </div>
  );
}
