'use client';

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import {
  computeRowCost, rowRecipeParts, costLine, compatibleUnits, marginPct, salePriceBeforeVat, formatMinutes, LINE_ISSUE_LABEL,
  type CostRawMaterial, type CostRecipe, type CostRow, type CostsData,
} from '@/lib/product-costs';
import { C, money } from '../../finance/components/shared';

const selectCls = 'w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A]';

/** '' → null, otherwise a finite number (NaN when invalid). */
const parseNum = (s: string): number | null => (s.trim() === '' ? null : Number(s));

/** A sub-recipe row being edited: units = how many of this product one batch makes. */
interface PartDraft { recipeId: string; units: string }

/** A direct raw material being edited: qty of `unit` used by ONE unit of the product. */
interface MaterialDraft { materialId: string; qty: string; unit: string }

export default function CostFormModal({ open, initial, data, rawById, recipesById, onClose, onSaved }: {
  open: boolean;
  /** Row to edit, or null for a new row. */
  initial: CostRow | null;
  data: CostsData;
  rawById: Map<string, CostRawMaterial>;
  recipesById: Map<string, CostRecipe>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [size, setSize] = useState('');
  const [targetKey, setTargetKey] = useState('');
  // Sub-recipes: one batch of each is enough for `units` units of this product.
  const [parts, setParts] = useState<PartDraft[]>([]);
  // Raw materials used directly per unit (box, note card…).
  const [items, setItems] = useState<MaterialDraft[]>([]);
  // Batch work time (minutes) per recipe id — saved on the recipe (migration 077).
  const [recipeTimes, setRecipeTimes] = useState<Record<string, string>>({});
  const [useRecipe, setUseRecipe] = useState(false);
  const [manualMaterials, setManualMaterials] = useState('');
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');
  const [units, setUnits] = useState('1');
  const [manualLabor, setManualLabor] = useState('');
  const [notes, setNotes] = useState('');
  /** Index of the sub-recipe whose ingredient breakdown is open. */
  const [showLines, setShowLines] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const r = initial;
    setName(r?.שם ?? '');
    setSize(r?.גודל ?? '');
    setTargetKey(r?.סוג_יעד && r.יעד_id ? `${r.סוג_יעד}:${r.יעד_id}` : '');
    const links = r?.מתכונים?.length
      ? r.מתכונים
      : r?.מתכון_id ? [{ מתכון_id: r.מתכון_id, יחידות: recipesById.get(r.מתכון_id)?.כמות_תוצר ?? 1 }] : [];
    setParts(links.map(l => ({ recipeId: l.מתכון_id, units: String(l.יחידות) })));
    setRecipeTimes(Object.fromEntries([...recipesById.values()].map(rc => [rc.id, rc.זמן_עבודה_דקות ? String(rc.זמן_עבודה_דקות) : ''])));
    setItems((r?.חומרים ?? []).map(l => ({ materialId: l.חומר_גלם_id, qty: String(l.כמות), unit: l.יחידת_מידה })));
    setUseRecipe(!!r?.חומרים_לפי_מתכון);
    setManualMaterials(r?.עלות_חומרים_ידנית != null ? String(r.עלות_חומרים_ידנית) : '');
    const total = Number(r?.זמן_עבודה_דקות) || 0;
    setHours(total ? String(Math.floor(total / 60)) : '');
    setMinutes(total ? String(Math.round((total % 60) * 10) / 10) : '');
    setUnits(String(r?.יחידות_בזמן_עבודה ?? 1));
    setManualLabor(r?.עלות_עבודה_ידנית != null ? String(r.עלות_עבודה_ידנית) : '');
    setNotes(r?.הערות ?? '');
    setShowLines(null);
  }, [open, initial, recipesById]);

  const products = useMemo(() => data.catalog.filter(c => c.type === 'sale_product' && (c.active || `${c.type}:${c.id}` === targetKey)), [data.catalog, targetKey]);
  const petitFours = useMemo(() => data.catalog.filter(c => c.type === 'petit_four' && (c.active || `${c.type}:${c.id}` === targetKey)), [data.catalog, targetKey]);
  const item = data.catalog.find(c => `${c.type}:${c.id}` === targetKey);

  const totalMinutes = (Number(hours) || 0) * 60 + (Number(minutes) || 0);
  // Rows with a recipe chosen; units fall back to the recipe's own yield.
  const links = useMemo(() => parts.filter(p => p.recipeId).map(p => ({
    מתכון_id: p.recipeId,
    יחידות: Number(p.units) > 0 ? Number(p.units) : (recipesById.get(p.recipeId)?.כמות_תוצר ?? 1),
  })), [parts, recipesById]);
  // Recipes with the batch times being edited here, for the live preview.
  const editedRecipes = useMemo(() => {
    const m = new Map(recipesById);
    for (const [id, t] of Object.entries(recipeTimes)) {
      const rc = m.get(id);
      if (rc) m.set(id, { ...rc, זמן_עבודה_דקות: Number(t) > 0 ? Number(t) : null });
    }
    return m;
  }, [recipesById, recipeTimes]);
  const recipeParts = useMemo(() => rowRecipeParts({ מתכון_id: null, מתכונים: links }, editedRecipes, rawById), [links, editedRecipes, rawById]);
  const partByRecipe = new Map(recipeParts.map(p => [p.recipe.id, p]));
  const hasRecipes = links.length > 0;
  // A cake already counts its layers — choosing one of them as well counts it twice.
  const doubleCounted = links.flatMap(l => recipesById.get(l.מתכון_id)?.שכבות ?? [])
    .filter(l => links.some(x => x.מתכון_id === l.שכבה_id))
    .map(l => recipesById.get(l.שכבה_id)?.שם_מתכון);
  // Rows with a material and a valid quantity.
  const materialLinks = useMemo(() => items.filter(m => m.materialId && Number(m.qty) > 0).map(m => ({
    חומר_גלם_id: m.materialId,
    כמות: Number(m.qty),
    יחידת_מידה: m.unit || rawById.get(m.materialId)?.יחידת_מידה || '',
  })), [items, rawById]);

  const preview = computeRowCost({
    מתכון_id: links[0]?.מתכון_id ?? null,
    מתכונים: links,
    חומרים: materialLinks,
    חומרים_לפי_מתכון: useRecipe && hasRecipes,
    עלות_חומרים_ידנית: parseNum(manualMaterials),
    זמן_עבודה_דקות: totalMinutes > 0 ? totalMinutes : null,
    יחידות_בזמן_עבודה: Number(units) > 0 ? Number(units) : 1,
    עלות_עבודה_ידנית: parseNum(manualLabor),
  }, editedRecipes, rawById, data.hourlyRate);
  // Before VAT: a linked catalog product's retail price less VAT, else the
  // price saved on the row itself.
  const salePrice = item?.type === 'sale_product' ? salePriceBeforeVat(item.price) : (initial?.מחיר_מכירה ?? null);
  const margin = marginPct(salePrice, preview.total);

  const setPart = (i: number, patch: Partial<PartDraft>) =>
    setParts(ps => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  // Choosing a recipe fills in its yield unless the units were already changed.
  const choosePartRecipe = (i: number, id: string) => {
    const prev = parts[i];
    const prevYield = prev?.recipeId ? recipesById.get(prev.recipeId)?.כמות_תוצר : undefined;
    const keepUnits = prev && prev.units.trim() !== '' && Number(prev.units) !== prevYield;
    setPart(i, { recipeId: id, units: keepUnits ? prev.units : String(recipesById.get(id)?.כמות_תוצר ?? '') });
  };

  const setItem = (i: number, patch: Partial<MaterialDraft>) =>
    setItems(ms => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  // Choosing a material sets the unit to the material's own (packaging → יחידה, quantity 1).
  const chooseItemMaterial = (i: number, id: string) => {
    const unit = rawById.get(id)?.יחידת_מידה ?? '';
    setItem(i, { materialId: id, unit, qty: items[i]?.qty.trim() ? items[i].qty : '1' });
  };

  // Linking a catalog item that has a recipe → suggest that recipe.
  const onTargetChange = (key: string) => {
    setTargetKey(key);
    if (parts.some(p => p.recipeId) || !key) return;
    const [type, id] = key.split(':');
    const match = data.recipes.find(r => r.production_target_type === type && r.production_target_id === id);
    if (match) setParts([{ recipeId: match.id, units: String(match.כמות_תוצר) }]);
    if (!name.trim()) {
      const c = data.catalog.find(x => `${x.type}:${x.id}` === key);
      if (c) setName(c.name);
    }
  };

  // Turn an Excel labor amount into minutes at the current hourly rate.
  const laborAsMinutes = data.hourlyRate && parseNum(manualLabor) ? (Number(manualLabor) / data.hourlyRate) * 60 : null;

  const save = async () => {
    if (!name.trim()) { toast.error('שם המוצר הוא שדה חובה'); return; }
    const nums = [parseNum(manualMaterials), parseNum(manualLabor), parseNum(hours), parseNum(minutes)];
    if (nums.some(n => n != null && (!Number.isFinite(n) || n < 0))) { toast.error('יש מספר לא תקין באחד השדות'); return; }
    if (!(Number(units) > 0)) { toast.error('מספר היחידות חייב להיות גדול מ-0'); return; }
    const chosen = parts.filter(p => p.recipeId);
    if (useRecipe && !chosen.length) { toast.error('כדי לחשב לפי מתכון יש לבחור מתכון'); return; }
    if (chosen.some(p => p.units.trim() !== '' && !(Number(p.units) > 0))) { toast.error('מספר היחידות מכל מתכון חייב להיות גדול מ-0'); return; }
    if (new Set(chosen.map(p => p.recipeId)).size !== chosen.length) { toast.error('אותו מתכון נבחר פעמיים'); return; }
    const chosenItems = items.filter(m => m.materialId);
    if (chosenItems.some(m => !(Number(m.qty) > 0))) { toast.error('הכמות של חומר גלם חייבת להיות גדולה מ-0'); return; }
    if (new Set(chosenItems.map(m => m.materialId)).size !== chosenItems.length) { toast.error('אותו חומר גלם נבחר פעמיים'); return; }
    // The chosen recipes and, for a recipe with layers, each of its layers.
    const timeIds = [...new Set(chosen.flatMap(p => [p.recipeId, ...(recipesById.get(p.recipeId)?.שכבות ?? []).map(l => l.שכבה_id)]))];
    if (timeIds.some(id => parseNum(recipeTimes[id] ?? '') != null && !(Number(recipeTimes[id]) >= 0))) { toast.error('זמן העבודה של מתכון לא תקין'); return; }
    // Only recipes whose time was changed here — the time belongs to the recipe.
    const changedTimes = timeIds
      .map(id => ({ מתכון_id: id, דקות: Number(recipeTimes[id]) > 0 ? Math.round(Number(recipeTimes[id]) * 100) / 100 : null }))
      .filter(t => t.דקות !== (recipesById.get(t.מתכון_id)?.זמן_עבודה_דקות ?? null));

    const [type, id] = targetKey ? targetKey.split(':') : [null, null];
    const body = {
      שם: name.trim(),
      גודל: size.trim() || null,
      סוג_יעד: type,
      יעד_id: id,
      מתכון_id: links[0]?.מתכון_id ?? null,
      מתכונים: links,
      // Before migration 071 send nothing, so saving other fields still works.
      ...(data.materialLinksReady || materialLinks.length ? { חומרים: materialLinks } : {}),
      ...(changedTimes.length ? { זמני_מתכונים: changedTimes } : {}),
      חומרים_לפי_מתכון: useRecipe && hasRecipes,
      עלות_חומרים_ידנית: parseNum(manualMaterials),
      זמן_עבודה_דקות: totalMinutes > 0 ? Math.round(totalMinutes * 100) / 100 : null,
      יחידות_בזמן_עבודה: Number(units),
      עלות_עבודה_ידנית: parseNum(manualLabor),
      הערות: notes.trim() || null,
    };
    setSaving(true);
    try {
      const res = await fetch(initial ? `/api/costs/${initial.id}` : '/api/costs', {
        method: initial ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'השמירה נכשלה');
      toast.success(initial ? 'העלות עודכנה' : 'המוצר נוסף לטבלת העלויות');
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'השמירה נכשלה');
    } finally {
      setSaving(false);
    }
  };

  const sectionCls = 'rounded-xl p-4 space-y-3';
  const sectionStyle = { backgroundColor: C.soft, border: `1px solid ${C.border}` };
  const radio = (checked: boolean) => ({ color: checked ? C.brand : C.sub, fontWeight: checked ? 500 : 400 });

  return (
    <Modal open={open} onClose={onClose} title={initial ? `עלות מוצר — ${initial.שם}` : 'מוצר חדש בטבלת העלויות'} size="lg">
      <div className="space-y-4" dir="rtl">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="שם המוצר" required value={name} onChange={e => setName(e.target.value)} maxLength={200} />
          <Input label="גודל" value={size} onChange={e => setSize(e.target.value)} placeholder="לדוגמה: קוטר 24" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label className="block text-xs font-medium" style={{ color: C.sub }}>מוצר בקטלוג (להצגת מחיר מכירה ורווח)</label>
          <select className={selectCls} value={targetKey} onChange={e => onTargetChange(e.target.value)}>
            <option value="">— לא מקושר —</option>
            <optgroup label="מוצרים">
              {products.map(p => <option key={p.id} value={`sale_product:${p.id}`}>{p.name}{p.sku ? ` · ${p.sku}` : ''}{p.price ? ` (${money(p.price)})` : ''}</option>)}
            </optgroup>
            <optgroup label="פטיפורים">
              {petitFours.map(p => <option key={p.id} value={`petit_four:${p.id}`}>{p.name}</option>)}
            </optgroup>
          </select>
        </div>

        {/* ── Materials ── */}
        <div className={sectionCls} style={sectionStyle}>
          <div className="text-sm font-semibold" style={{ color: C.text }}>עלות חומרים ליחידה</div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-1.5 cursor-pointer" style={radio(!useRecipe)}>
              <input type="radio" checked={!useRecipe} onChange={() => setUseRecipe(false)} /> סכום ידני
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer" style={radio(useRecipe)}>
              <input type="radio" checked={useRecipe} onChange={() => setUseRecipe(true)} /> לפי מתכונים (מתעדכן לפי מחירי חומרי הגלם)
            </label>
          </div>
          <Input label="עלות חומרים ידנית (₪ ליחידה)" type="number" min={0} step={0.01}
            value={manualMaterials} onChange={e => setManualMaterials(e.target.value)} disabled={useRecipe} />

          {/* ── Sub-recipes ── */}
          <div className="space-y-2">
            <div className="text-xs font-medium" style={{ color: C.sub }}>
              מתכונים שמרכיבים את המוצר — ולכל מתכון: לכמה יחידות של המוצר מספיקה אצווה אחת שלו
            </div>
            {parts.length === 0 && (
              <div className="text-xs" style={{ color: C.faint }}>עדיין לא נבחרו מתכונים.</div>
            )}
            {parts.map((p, i) => {
              const part = p.recipeId ? partByRecipe.get(p.recipeId) : undefined;
              const rc = part?.cost;
              return (
                <div key={i} className="rounded-lg bg-white p-2.5 space-y-1.5" style={{ border: `1px solid ${C.border}` }}>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex-1 min-w-[180px] space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>מתכון</label>
                      <select className={selectCls} value={p.recipeId} onChange={e => choosePartRecipe(i, e.target.value)} aria-label={`מתכון ${i + 1}`}>
                        <option value="">— בחירת מתכון —</option>
                        {data.recipes
                          .filter(r => r.id === p.recipeId || !parts.some(x => x.recipeId === r.id))
                          .map(r => <option key={r.id} value={r.id}>{r.שם_מתכון} ({r.כמות_תוצר} {r.יחידת_תפוקה || 'יח׳'})</option>)}
                      </select>
                    </div>
                    <div className="w-32 space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>יחידות מאצווה</label>
                      <input type="number" min={0.01} step={1} value={p.units} disabled={!p.recipeId}
                        onChange={e => setPart(i, { units: e.target.value })} aria-label={`יחידות ממתכון ${i + 1}`}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white tabular-nums focus:outline-none focus:border-[#C9A46A]" />
                    </div>
                    <div className="w-36 space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>זמן עבודה לאצווה (דק׳)</label>
                      <input type="number" min={0} step={1} value={p.recipeId ? recipeTimes[p.recipeId] ?? '' : ''}
                        disabled={!p.recipeId || !data.recipeLaborReady}
                        onChange={e => setRecipeTimes(t => ({ ...t, [p.recipeId]: e.target.value }))} aria-label={`זמן עבודה למתכון ${i + 1}`}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white tabular-nums focus:outline-none focus:border-[#C9A46A]" />
                    </div>
                    <button type="button" onClick={() => { setParts(ps => ps.filter((_, j) => j !== i)); setShowLines(null); }}
                      className="px-2 py-2 text-xs rounded-md" style={{ color: C.red }}>
                      הסרה
                    </button>
                  </div>
                  {part && rc && (
                    <div className="text-xs" style={{ color: C.sub }}>
                      {money(rc.batchTotal)} לאצווה ÷ {part.units} יחידות = <b style={{ color: C.text }}>{money(Math.round(part.perUnit * 100) / 100)} ליחידה</b>
                      {part.units !== rc.yield && <span style={{ color: C.faint }}> (במתכון כתוב שיוצאות {rc.yield})</span>}
                      {rc.issues > 0 && <span style={{ color: C.amber }}> · {rc.issues} רכיבים לא חושבו (חסר מחיר / יחידות לא תואמות) — העלות חלקית</span>}
                      {rc.lines.some(l => l.suspicious) && <span style={{ color: C.amber }}> · יש מחיר חשוד (מחיר לגרם/מ״ל גבוה מדי)</span>}
                      {part.minutesPerUnit > 0 && (
                        <> · עבודה: {formatMinutes(part.recipe.זמן_עבודה_דקות)} לאצווה ÷ {part.units} = <b style={{ color: C.text }}>{formatMinutes(part.minutesPerUnit)} ליחידה</b></>
                      )}
                      {' '}
                      <button type="button" className="underline" style={{ color: C.brand }} onClick={() => setShowLines(s => (s === i ? null : i))}>
                        {showLines === i ? 'הסתרת פירוט' : 'פירוט רכיבים'}
                      </button>
                    </div>
                  )}
                  {data.recipeLaborReady && (recipesById.get(p.recipeId)?.שכבות?.length ?? 0) > 0 && (
                    <div className="rounded-lg p-2 space-y-1" style={{ backgroundColor: C.soft }}>
                      <div className="text-[11px]" style={{ color: C.sub }}>זמן עבודה לכל שכבה (דקות, לכמות שבמתכון השכבה)</div>
                      {recipesById.get(p.recipeId)!.שכבות!.map(l => {
                        const layerName = recipesById.get(l.שכבה_id)?.שם_מתכון ?? '';
                        return (
                          <label key={l.שכבה_id} className="flex items-center justify-between gap-2 text-xs" style={{ color: C.text }}>
                            <span>{layerName}{l.כמות_אצוות !== 1 && <span style={{ color: C.faint }}> ×{l.כמות_אצוות}</span>}</span>
                            <input type="number" min={0} step={1} value={recipeTimes[l.שכבה_id] ?? ''} aria-label={`זמן עבודה לשכבה ${layerName}`}
                              onChange={e => setRecipeTimes(t => ({ ...t, [l.שכבה_id]: e.target.value }))}
                              className="w-20 px-2 py-1 rounded-md border border-[#E8DED2] bg-white tabular-nums focus:outline-none focus:border-[#C9A46A]" />
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {part && rc && showLines === i && (
                    <div className="rounded-lg bg-white overflow-x-auto" style={{ border: `1px solid ${C.border}` }}>
                      <table className="w-full text-xs">
                        <tbody>
                          {rc.lines.map((l, k) => (
                            <tr key={k} className="border-t first:border-t-0" style={{ borderColor: C.border }}>
                              <td className="px-2 py-1" style={{ color: C.text }}>{l.name}</td>
                              <td className="px-2 py-1 tabular-nums whitespace-nowrap">{l.qty} {l.unit}</td>
                              <td className="px-2 py-1 whitespace-nowrap" style={l.suspicious ? { color: C.amber } : undefined}>
                                {l.price != null ? `${money(l.price)} ל-${l.materialUnit} (לפני מע״מ)` : ''}
                                {l.suspicious ? ' ⚠ מחיר חשוד' : ''}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap tabular-nums" style={{ color: l.issue ? C.amber : C.text }}>
                                {l.issue ? LINE_ISSUE_LABEL[l.issue] + (l.issue === 'unit_mismatch' ? ` (${l.unit} ↔ ${l.materialUnit})` : '') : money(Math.round((l.cost ?? 0) * 100) / 100)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => setParts(ps => [...ps, { recipeId: '', units: '' }])}
                disabled={parts.length >= 30}
                className="text-xs font-medium underline" style={{ color: C.brand }}>
                + הוספת מתכון
              </button>
              {recipeParts.length > 1 && (
                <span className="text-xs" style={{ color: C.sub }}>
                  סה״כ חומרים מכל המתכונים: <b style={{ color: C.text }}>{money(Math.round(recipeParts.reduce((s, x) => s + x.perUnit, 0) * 100) / 100)} ליחידה</b>
                </span>
              )}
            </div>
            {doubleCounted.length > 0 && (
              <div className="text-xs" style={{ color: C.amber }}>
                ⚠ נספר פעמיים: {doubleCounted.join(', ')} — כבר כלול כשכבה בתוך מתכון אחר שנבחר כאן. כדאי להסיר אותו מהרשימה.
              </div>
            )}
            {hasRecipes && data.recipeLaborReady && (
              <div className="text-xs" style={{ color: C.faint }}>
                זמן העבודה נשמר על המתכון עצמו — ומתעדכן בכל המוצרים שמשתמשים באותו מתכון.
              </div>
            )}
            {!data.recipeLaborReady && (
              <div className="text-xs" style={{ color: C.amber }}>
                כדי להזין זמן עבודה לפי מתכון יש להריץ את מיגרציה 077 ב-Supabase.
              </div>
            )}
            {!data.recipeLinksReady && (
              <div className="text-xs" style={{ color: C.amber }}>
                כדי לשייך יותר ממתכון אחד, או לשנות כמה יחידות יוצאות ממתכון, יש להריץ את מיגרציה 070 ב-Supabase.
              </div>
            )}
          </div>

          {/* ── Direct raw materials (box, note card…) ── */}
          <div className="space-y-2 pt-1">
            <div className="text-xs font-medium" style={{ color: C.sub }}>
              חומרי גלם נוספים ליחידה — קופסה, פתקית, סרט וכו׳ (בלי מתכון). נוספים לעלות החומרים בכל מקרה
            </div>
            {items.length === 0 && (
              <div className="text-xs" style={{ color: C.faint }}>עדיין לא נוספו חומרי גלם.</div>
            )}
            {items.map((m, i) => {
              const mat = m.materialId ? rawById.get(m.materialId) : undefined;
              const line = m.materialId && Number(m.qty) > 0 ? costLine(m.materialId, Number(m.qty), m.unit || mat?.יחידת_מידה || '', rawById) : null;
              return (
                <div key={i} className="rounded-lg bg-white p-2.5 space-y-1.5" style={{ border: `1px solid ${C.border}` }}>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex-1 min-w-[180px] space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>חומר גלם</label>
                      <select className={selectCls} value={m.materialId} onChange={e => chooseItemMaterial(i, e.target.value)} aria-label={`חומר גלם ${i + 1}`}>
                        <option value="">— בחירת חומר גלם —</option>
                        {data.rawMaterials
                          .filter(r => r.id === m.materialId || !items.some(x => x.materialId === r.id))
                          .map(r => <option key={r.id} value={r.id}>{r.שם_חומר_גלם} ({r.יחידת_מידה})</option>)}
                      </select>
                    </div>
                    <div className="w-24 space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>כמות ליחידה</label>
                      <input type="number" min={0} step="any" value={m.qty} disabled={!m.materialId}
                        onChange={e => setItem(i, { qty: e.target.value })} aria-label={`כמות חומר גלם ${i + 1}`}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white tabular-nums focus:outline-none focus:border-[#C9A46A]" />
                    </div>
                    <div className="w-24 space-y-1">
                      <label className="block text-[11px]" style={{ color: C.sub }}>יחידה</label>
                      <select className={selectCls} value={m.unit} disabled={!mat} onChange={e => setItem(i, { unit: e.target.value })} aria-label={`יחידת מידה ${i + 1}`}>
                        {(mat ? [...new Set([...compatibleUnits(mat.יחידת_מידה), ...(m.unit ? [m.unit] : [])])] : [m.unit]).map(u => (
                          <option key={u} value={u}>{u || '—'}</option>
                        ))}
                      </select>
                    </div>
                    <button type="button" onClick={() => setItems(ms => ms.filter((_, j) => j !== i))}
                      className="px-2 py-2 text-xs rounded-md" style={{ color: C.red }}>
                      הסרה
                    </button>
                  </div>
                  {line && (
                    <div className="text-xs" style={{ color: line.issue || line.suspicious ? C.amber : C.sub }}>
                      {line.issue
                        ? LINE_ISSUE_LABEL[line.issue] + (line.issue === 'unit_mismatch' ? ` (${line.unit} ↔ ${line.materialUnit})` : '')
                        : <>{line.qty} {line.unit} × {money(line.price ?? 0)} ל-{line.materialUnit} (לפני מע״מ) = <b style={{ color: C.text }}>{money(Math.round((line.cost ?? 0) * 100) / 100)} ליחידה</b></>}
                      {line.suspicious && ' · ⚠ מחיר חשוד (מחיר לגרם/מ״ל גבוה מדי)'}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => setItems(ms => [...ms, { materialId: '', qty: '', unit: '' }])}
                disabled={items.length >= 50}
                className="text-xs font-medium underline" style={{ color: C.brand }}>
                + הוספת חומר גלם
              </button>
              {preview.extraCount > 1 && (
                <span className="text-xs" style={{ color: C.sub }}>
                  סה״כ חומרי גלם נוספים: <b style={{ color: C.text }}>{money(preview.extraMaterials)} ליחידה</b>
                </span>
              )}
            </div>
            {!data.materialLinksReady && (
              <div className="text-xs" style={{ color: C.amber }}>
                כדי לשמור חומרי גלם ישירות למוצר יש להריץ את מיגרציה 071 ב-Supabase.
              </div>
            )}
          </div>
        </div>

        {/* ── Labor ── */}
        <div className={sectionCls} style={sectionStyle}>
          <div className="text-sm font-semibold" style={{ color: C.text }}>זמן עבודה</div>
          {preview.recipeMinutes > 0 && (
            <div className="text-xs" style={{ color: C.sub }}>
              מהמתכונים: <b style={{ color: C.text }}>{formatMinutes(preview.recipeMinutes)} ליחידה</b>.
              {' '}כאן אפשר להוסיף זמן שלא שייך לאף מתכון — הרכבה, קישוט, אריזה.
            </div>
          )}
          {preview.recipeMinutes > 0 && totalMinutes > 0 && (
            <div className="text-xs" style={{ color: C.amber }}>
              שימי לב: הזמן שכאן מתווסף לזמן המתכונים. אם הוא כבר כולל את הכנת המתכונים — יש למחוק אותו כדי שלא ייספר פעמיים.
            </div>
          )}
          <div className="text-xs font-medium" style={{ color: C.sub }}>{hasRecipes ? 'זמן נוסף למוצר עצמו' : 'זמן עבודה למוצר'}</div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="שעות" type="number" min={0} step={1} value={hours} onChange={e => setHours(e.target.value)} />
            <Input label="דקות" type="number" min={0} step={1} value={minutes} onChange={e => setMinutes(e.target.value)} />
            <Input label="כמה יחידות מייצרים בזמן הזה" type="number" min={1} step={1} value={units} onChange={e => setUnits(e.target.value)} />
          </div>
          <div className="text-xs" style={{ color: C.sub }}>
            {preview.minutesPerUnit > 0 && data.hourlyRate
              ? <>עבודה: {money(data.hourlyRate)} לשעה × {formatMinutes(preview.minutesPerUnit)} ליחידה
                  {preview.recipeMinutes > 0 && preview.extraMinutes > 0 && <> ({formatMinutes(preview.recipeMinutes)} מתכונים + {formatMinutes(preview.extraMinutes)} נוסף)</>}
                  {' '}= <b style={{ color: C.text }}>{money(preview.labor ?? 0)} ליחידה</b></>
              : preview.minutesPerUnit > 0
                ? <span style={{ color: C.amber }}>כדי לחשב לפי זמן, יש להגדיר עלות שעת עבודה בראש העמוד.</span>
                : hasRecipes
                  ? 'הכי מדויק: להזין זמן עבודה לאצווה בכל מתכון למעלה.'
                  : 'אפשר להזין זמן לאצווה שלמה (למשל 4 שעות ל-100 פטיפורים) או ליחידה אחת.'}
          </div>
          <Input label="עלות עבודה ידנית (₪ ליחידה) — בשימוש כשאין זמן עבודה" type="number" min={0} step={0.01}
            value={manualLabor} onChange={e => setManualLabor(e.target.value)} />
          {laborAsMinutes != null && preview.minutesPerUnit === 0 && (
            <div className="text-xs" style={{ color: C.sub }}>
              לפי עלות שעה של {money(data.hourlyRate!)}, {money(Number(manualLabor))} עבודה ≈ {Math.round(laborAsMinutes * 10) / 10} דקות ליחידה.{' '}
              <button type="button" className="underline" style={{ color: C.brand }}
                onClick={() => { const m = Math.round(laborAsMinutes * 10) / 10; setHours(String(Math.floor(m / 60))); setMinutes(String(Math.round((m % 60) * 10) / 10)); setUnits('1'); }}>
                להעביר לזמן עבודה
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium" style={{ color: C.sub }}>הערות</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} maxLength={1000}
            className="w-full px-3 py-2 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A]" />
        </div>

        {/* ── Live summary ── */}
        <div className="rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm" style={{ border: `1px solid ${C.gold}` }}>
          <span style={{ color: C.sub }}>חומרים <b className="tabular-nums" style={{ color: C.text }}>{preview.materials == null ? '—' : money(preview.materials)}</b></span>
          <span style={{ color: C.sub }}>+ עבודה <b className="tabular-nums" style={{ color: C.text }}>{preview.labor == null ? '—' : money(preview.labor)}</b></span>
          <span style={{ color: C.sub }}>= עלות ליחידה <b className="tabular-nums text-base" style={{ color: C.brand }}>{preview.total == null ? '—' : money(preview.total)}</b></span>
          {salePrice ? (
            <span style={{ color: C.sub }}>
              מחיר מכירה {money(salePrice)} לפני מע״מ
              {margin != null && <> · רווח <b style={{ color: margin >= 0 ? C.green : C.red }}>{margin}%</b></>}
            </span>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" onClick={onClose} disabled={saving}>ביטול</Button>
          <Button onClick={save} loading={saving}>שמירה</Button>
        </div>
      </div>
    </Modal>
  );
}
