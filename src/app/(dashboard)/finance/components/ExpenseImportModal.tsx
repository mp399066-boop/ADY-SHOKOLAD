'use client';

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useOptionList } from '@/hooks/useOptionList';
import { NO_VAT_CATEGORIES, round2 } from '@/lib/finance';
import {
  amountsAreReversed, detectHeaderRow, guessMapping, parseRows, FIELD_LABELS,
  type FieldKey, type ParsedExpenseRow, type RawCell,
} from '@/lib/finance-import-parse';
import { fmtDate } from '@/lib/finance-export';
import { C, money, Th, Td, THEAD_STYLE } from './shared';

const selectCls = 'w-full px-2 py-1.5 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A]';
const FIELDS: FieldKey[] = ['date', 'amount', 'payee', 'category', 'description', 'vat', 'net', 'docNumber'];

const PAGE = 300;

interface SavedInfo {
  שם_ספק: string | null; מספר_מסמך: string | null; תיאור: string | null;
  קטגוריה: string; מקור: string | null; תאריך_יצירה: string | null;
}

/** What the server found about one row (same order as the valid rows). */
type RowCheck =
  | { status: 'new' }
  | { status: 'exists'; existing: SavedInfo }
  | { status: 'repeat'; of: number }
  /** Same date and amount only — against a saved expense or an earlier row. */
  | { status: 'similar'; existing?: SavedInfo; of?: number }
  | { status: 'invalid'; error?: string };
type Filter = 'all' | 'new' | 'dup' | 'similar';

/** Reads xlsx/xls/csv into a grid of raw cells (first sheet). */
async function readGrid(file: File): Promise<RawCell[][]> {
  const XLSX = await import('xlsx');
  const buf = await file.arrayBuffer();
  let wb;
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') {
    // Israeli bookkeeping exports are often windows-1255, not UTF-8.
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      text = new TextDecoder('windows-1255').decode(buf);
    }
    // raw: keep dates as text so 01/02/2026 isn't read month-first.
    wb = XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
  } else {
    wb = XLSX.read(buf, { type: 'array' });
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  return XLSX.utils.sheet_to_json<RawCell[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
}

export default function ExpenseImportModal({ open, onClose, onImported }: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const { values: categories } = useOptionList('expense_categories');
  const [fileName, setFileName] = useState('');
  const [grid, setGrid] = useState<RawCell[][]>([]);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Record<FieldKey, number> | null>(null);
  const [defaultCategory, setDefaultCategory] = useState('ספקים וחומרי גלם');
  const [assumeVat, setAssumeVat] = useState(true);
  const [importing, setImporting] = useState(false);
  const [checks, setChecks] = useState<RowCheck[] | null>(null); // null = not checked yet
  const [checkError, setCheckError] = useState('');
  const [recheck, setRecheck] = useState(0);
  /** The user's own ticks, by index in `ok`. Without one: new = in, duplicate / to-check = out. */
  const [choice, setChoice] = useState<Record<number, boolean>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(PAGE);

  function reset() {
    setFileName(''); setGrid([]); setHeaderRow(0); setMapping(null);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return toast.error('הקובץ גדול מדי (עד 10MB)');
    try {
      const g = await readGrid(file);
      if (g.length < 2) return toast.error('לא נמצאו שורות בקובץ');
      const h = detectHeaderRow(g);
      setFileName(file.name);
      setGrid(g);
      setHeaderRow(h);
      setMapping(guessMapping(g[h] ?? []));
    } catch (e) {
      console.error('[expense import] read failed', e instanceof Error ? e.message : e);
      toast.error('לא ניתן לקרוא את הקובץ. נסי לשמור אותו כ-Excel (xlsx) או CSV.');
    }
  }

  const headers = grid[headerRow] ?? [];
  const columnCount = Math.max(0, ...grid.slice(headerRow, headerRow + 50).map(r => r.length));

  const parsed = useMemo(() => {
    if (!mapping) return [];
    return parseRows(grid.slice(headerRow + 1), headerRow + 2, {
      mapping, defaultCategory, assumeVatIncluded: assumeVat, noVatCategories: NO_VAT_CATEGORIES,
    });
  }, [grid, headerRow, mapping, defaultCategory, assumeVat]);

  const ok = useMemo(() => parsed.filter(r => r.ok), [parsed]);
  const bad = parsed.filter(r => !r.ok);
  const credits = ok.filter(r => r.data!.סכום < 0);
  const total = round2(ok.reduce((s, r) => s + r.data!.סכום, 0));
  const creditsTotal = round2(credits.reduce((s, r) => s - r.data!.סכום, 0));
  const reversed = useMemo(() => !!mapping && amountsAreReversed(grid.slice(headerRow + 1), mapping), [grid, headerRow, mapping]);

  // Ask the server which rows are already saved / repeated (writes nothing).
  useEffect(() => {
    setChecks(null); setCheckError(''); setChoice({}); setFilter('all'); setLimit(PAGE);
    if (!open || !ok.length) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/finance/expenses/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rows: ok.map(r => r.data), dryRun: true }),
          signal: ctrl.signal,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(json.checks)) throw new Error(json.error || 'בדיקת הכפילויות נכשלה');
        if (!ctrl.signal.aborted) setChecks(json.checks);
      } catch (e) {
        if (!ctrl.signal.aborted) setCheckError(e instanceof Error ? e.message : 'בדיקת הכפילויות נכשלה');
      }
    }, 300);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [ok, open, recheck]);

  const isDup = (i: number) => checks?.[i]?.status === 'exists' || checks?.[i]?.status === 'repeat';
  const isSimilar = (i: number) => checks?.[i]?.status === 'similar';
  const isFlagged = (i: number) => isDup(i) || isSimilar(i);
  const isIn = (i: number) => !!checks?.[i] && checks[i].status !== 'invalid' && (choice[i] ?? checks[i].status === 'new');
  const dupIdx = ok.map((_, i) => i).filter(isDup);
  const chosen = ok.map((_, i) => i).filter(isIn);
  const chosenTotal = round2(chosen.reduce((s, i) => s + ok[i].data!.סכום, 0));
  const count = (st: RowCheck['status']) => checks?.filter(x => x.status === st).length ?? 0;
  const setMany = (idx: number[], value: boolean) =>
    setChoice(prev => ({ ...prev, ...Object.fromEntries(idx.map(i => [i, value])) }));

  // Table rows: every parsed row with its index in `ok` (-1 = unreadable row).
  let n = 0;
  const visible = parsed
    .map(r => ({ r, i: r.ok ? n++ : -1 }))
    .filter(({ i }) => filter === 'all' || (i >= 0 && (filter === 'dup' ? isDup(i) : filter === 'similar' ? isSimilar(i) : checks?.[i]?.status === 'new')));

  async function doImport() {
    if (!checks || !chosen.length) return;
    setImporting(true);
    try {
      const res = await fetch('/api/finance/expenses/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: chosen.map(i => ok[i].data),
          // Duplicates / similar rows the user ticked on purpose.
          force: chosen.flatMap((i, pos) => (isFlagged(i) ? [pos] : [])),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'הייבוא נכשל');
      toast.success(`נקלטו ${json.inserted} הוצאות${json.duplicates ? ` · ${json.duplicates} כבר היו קיימות ודולגו` : ''}`, { duration: 6000 });
      onImported();
      reset();
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'הייבוא נכשל');
      setRecheck(k => k + 1); // part of the file may already be saved — check again before a retry
    } finally {
      setImporting(false);
    }
  }

  const colLabel = (i: number) => {
    const h = String(headers[i] ?? '').trim();
    return h ? `${h}` : `עמודה ${i + 1}`;
  };

  return (
    <Modal open={open} onClose={() => { reset(); onClose(); }} title="ייבוא הוצאות מקובץ (הנהלת חשבונות)" size="xl">
      <div className="space-y-4">
        <div className="text-sm space-y-1" style={{ color: C.sub }}>
          <p>מעלים קובץ Excel או CSV שמייצאים מהנהלת החשבונות (כרטסת ספקים / דוח הוצאות). המערכת מזהה את העמודות לבד — אפשר לתקן את ההתאמה למטה לפני הייבוא.</p>
          <p>ייבוא חוזר של אותו קובץ לא יכפיל הוצאות — שורה עם אותו תאריך, סכום, ספק ומס׳ מסמך מסומנת ככפולה, ושורה שרק התאריך והסכום שלה זהים מסומנת לבדיקה. שתיהן לא נכנסות, אלא אם מסמנים אותן.</p>
        </div>

        <label className="flex items-center justify-center gap-2 rounded-xl px-4 py-5 cursor-pointer text-sm"
          style={{ border: `2px dashed ${C.border}`, backgroundColor: C.soft, color: C.brand }}>
          <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
            onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          {fileName ? `📄 ${fileName} — לחצי להחלפה` : '📂 בחירת קובץ Excel / CSV'}
        </label>

        {mapping && (
          <>
            <div className="rounded-xl p-4 space-y-3" style={{ border: `1px solid ${C.border}` }}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span style={{ color: C.sub }}>שורת הכותרות היא שורה</span>
                <select className={`${selectCls} !w-auto`} value={headerRow}
                  onChange={e => { const h = Number(e.target.value); setHeaderRow(h); setMapping(guessMapping(grid[h] ?? [])); }}>
                  {grid.slice(0, 25).map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {FIELDS.map(f => (
                  <div key={f} className="space-y-1">
                    <label className="block text-xs font-medium" style={{ color: C.sub }}>
                      {FIELD_LABELS[f]}{(f === 'date' || f === 'amount') && <span style={{ color: C.red }}>*</span>}
                    </label>
                    <select className={selectCls} value={mapping[f]}
                      onChange={e => setMapping({ ...mapping, [f]: Number(e.target.value) })}>
                      <option value={-1}>— אין —</option>
                      {Array.from({ length: columnCount }, (_, i) => <option key={i} value={i}>{colLabel(i)}</option>)}
                    </select>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium" style={{ color: C.sub }}>קטגוריה לשורות בלי קטגוריה</label>
                  <select className={selectCls} value={defaultCategory} onChange={e => setDefaultCategory(e.target.value)}>
                    {categories.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                {mapping.vat < 0 && mapping.net < 0 && (
                  <label className="flex items-center gap-2 text-sm mt-5" style={{ color: C.text }}>
                    <input type="checkbox" checked={assumeVat} onChange={e => setAssumeVat(e.target.checked)} />
                    אין עמודת מע״מ — הסכומים כוללים מע״מ 18% (משכורות/ביטוחים תמיד ללא מע״מ)
                  </label>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-sm">
              <span style={{ color: C.green }}>✓ {ok.length} שורות תקינות · סה״כ {money(total)}</span>
              {credits.length > 0 && (
                <span style={{ color: C.sub }}>
                  הוצאות {money(round2(total + creditsTotal))} פחות {credits.length} זיכויים {money(creditsTotal)}
                </span>
              )}
              {reversed && <span style={{ color: C.amber }}>בקובץ ההוצאות רשומות במינוס — הן נקראו כהוצאות, וסכומים בפלוס כזיכויים</span>}
              {bad.length > 0 && <span style={{ color: C.red }}>✗ {bad.length} שורות ידולגו</span>}
            </div>

            {ok.length > 0 && !checks && !checkError && <p className="text-sm" style={{ color: C.sub }}>בודק מה כבר קיים במערכת…</p>}
            {checkError && (
              <div className="flex flex-wrap items-center gap-3 text-sm" style={{ color: C.red }}>
                <span>{checkError}</span>
                <Button variant="outline" size="sm" onClick={() => setRecheck(k => k + 1)}>בדיקה חוזרת</Button>
              </div>
            )}
            {checks && (
              <div className="rounded-xl px-4 py-3 space-y-2 text-sm" style={{ border: `1px solid ${C.border}`, backgroundColor: dupIdx.length || count('similar') ? C.amberBg : C.soft }}>
                <div className="flex flex-wrap items-center gap-2">
                  {([['all', 'הכל', parsed.length], ['new', 'חדשות', count('new')], ['dup', 'כפולות', dupIdx.length], ['similar', 'לבדיקה', count('similar')]] as [Filter, string, number][]).map(([k, label, num]) => (
                    <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setLimit(PAGE); }}
                      className="px-3 py-1 rounded-lg text-xs font-medium"
                      style={{ border: `1px solid ${C.border}`, backgroundColor: filter === k ? C.choc : '#fff', color: filter === k ? '#FBF0E4' : C.text }}>
                      {label} ({num})
                    </button>
                  ))}
                  {dupIdx.length > 0 && (
                    <>
                      <button type="button" className="text-xs underline" style={{ color: C.brand }} onClick={() => setMany(dupIdx, true)}>להכניס את כל הכפולות</button>
                      <button type="button" className="text-xs underline" style={{ color: C.brand }} onClick={() => setMany(dupIdx, false)}>לדלג על כל הכפולות</button>
                    </>
                  )}
                </div>
                {dupIdx.length > 0 && (
                  <p style={{ color: C.amber }}>
                    {count('exists')} שורות כבר קיימות במערכת · {count('repeat')} שורות חוזרות בתוך הקובץ. הן לא ייכנסו, אלא אם מסמנים אותן.
                  </p>
                )}
                {count('similar') > 0 && (
                  <p style={{ color: C.red }}>
                    <b>{count('similar')} שורות לבדיקה</b> — התאריך והסכום זהים להוצאה אחרת, אבל הספק או מס׳ המסמך שונים. הן לא ייכנסו, אלא אם מסמנים אותן.
                  </p>
                )}
                <p style={{ color: C.text }}>ייכנסו <b>{chosen.length}</b> שורות · סה״כ <b>{money(chosenTotal)}</b></p>
              </div>
            )}

            <div className="rounded-xl overflow-auto" style={{ border: `1px solid ${C.border}`, maxHeight: '38vh' }}>
              <table className="w-full">
                <thead className="sticky top-0" style={THEAD_STYLE}>
                  <tr><Th>להכניס</Th><Th>שורה</Th><Th>מצב</Th><Th>תאריך</Th><Th>ספק / שם</Th><Th>קטגוריה</Th><Th>תיאור</Th><Th>סכום</Th><Th>מע״מ</Th><Th>מס׳ מסמך</Th></tr>
                </thead>
                <tbody>
                  {visible.slice(0, limit).map(({ r, i }) => {
                    const ch = i >= 0 ? checks?.[i] : undefined;
                    return (
                      <tr key={r.line} style={{ borderTop: `1px solid ${C.border}`, backgroundColor: !r.ok || ch?.status === 'invalid' ? C.redBg : isFlagged(i) ? C.amberBg : undefined }}>
                        <Td>
                          {r.ok && (
                            <input type="checkbox" className="w-4 h-4" aria-label={`להכניס את שורה ${r.line}`}
                              checked={isIn(i)} disabled={!ch || ch.status === 'invalid' || importing}
                              onChange={e => setMany([i], e.target.checked)} />
                          )}
                        </Td>
                        <Td style={{ color: C.faint }}>{r.line}</Td>
                        {r.ok ? (
                          <>
                            <Td><CheckNote check={ch} doc={r.data!.מספר_מסמך} rowOf={x => ok[x]} /></Td>
                            <Td>{fmtDate(r.data!.תאריך)}</Td>
                            <Td>{r.data!.שם_ספק ?? '—'}</Td>
                            <Td>{r.data!.קטגוריה}</Td>
                            <Td className="max-w-[220px] truncate">{r.data!.תיאור ?? ''}</Td>
                            <Td className="tabular-nums" style={r.data!.סכום < 0 ? { color: C.green } : undefined}>
                              {money(r.data!.סכום)}{r.data!.סכום < 0 && ' (זיכוי)'}
                            </Td>
                            <Td className="tabular-nums">{money(r.data!.מעמ)}</Td>
                            <Td>{r.data!.מספר_מסמך ?? ''}</Td>
                          </>
                        ) : (
                          <td colSpan={8} className="px-3 py-2 text-xs" style={{ color: C.red }}>{r.error}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visible.length > limit && (
                <button type="button" className="w-full text-xs p-2 underline" style={{ color: C.brand }} onClick={() => setLimit(l => l + PAGE)}>
                  מוצגות {limit} מתוך {visible.length} שורות — להציג עוד
                </button>
              )}
            </div>
          </>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { reset(); onClose(); }}>ביטול</Button>
          <Button onClick={doImport} loading={importing} disabled={!checks || !chosen.length}>ייבוא {chosen.length ? `${chosen.length} הוצאות` : ''}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** The status of one row; for a saved expense — what is already in the system. */
function CheckNote({ check, doc, rowOf }: {
  check: RowCheck | undefined;
  doc: string | null;
  rowOf: (i: number) => ParsedExpenseRow | undefined;
}) {
  if (!check) return <span style={{ color: C.faint }}>…</span>;
  if (check.status === 'new') return <span style={{ color: C.green }}>חדשה</span>;
  if (check.status === 'invalid') return <span style={{ color: C.red }}>{check.error ?? 'שורה לא תקינה'}</span>;
  if (check.status === 'repeat') return <span style={{ color: C.amber }}>כפולה בקובץ — זהה לשורה {rowOf(check.of)?.line}</span>;
  const similar = check.status === 'similar';
  const e = check.existing;
  // Both reference numbers side by side, so a small difference is easy to spot.
  const docs = (other: string | null | undefined) => `מס׳ מסמך: ${other || '—'} (בשורה הזו: ${doc || '—'})`;
  if (!e) {
    const other = check.status === 'similar' && check.of != null ? rowOf(check.of) : undefined;
    return (
      <div style={{ color: C.red }}>
        לבדיקה — תאריך וסכום זהים לשורה {other?.line}
        <div className="text-xs whitespace-normal min-w-[180px]" style={{ color: C.sub }}>
          ספק: {other?.data?.שם_ספק || '—'} · {docs(other?.data?.מספר_מסמך)}
        </div>
      </div>
    );
  }
  return (
    <div style={{ color: similar ? C.red : C.amber }}>
      {similar ? 'לבדיקה — תאריך וסכום זהים להוצאה קיימת' : 'כבר קיימת במערכת'}
      <div className="text-xs whitespace-normal min-w-[180px]" style={{ color: C.sub }}>
        {[
          similar && `ספק: ${e.שם_ספק || '—'}`,
          similar && docs(e.מספר_מסמך),
          e.תאריך_יצירה && `נרשמה ב-${fmtDate(e.תאריך_יצירה.slice(0, 10))}`,
          e.מקור && `מקור: ${e.מקור}`,
          e.קטגוריה,
          e.תיאור,
        ].filter(Boolean).join(' · ')}
      </div>
    </div>
  );
}
