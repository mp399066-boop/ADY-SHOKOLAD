'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, Copy, Layers, Search } from 'lucide-react';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageLoading } from '@/components/ui/LoadingSpinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { Combobox } from '@/components/ui/Combobox';
import { productSearchText } from '@/lib/normalize';
import toast from 'react-hot-toast';
import { exportToCsv } from '@/lib/exportCsv';
import { useOptionList } from '@/hooks/useOptionList';
import { useSystemConfig } from '@/hooks/useSystemConfig';
import { IconEdit, IconExport, IconTrash } from '@/components/icons';
import { ActionBtn } from '@/components/ui/RowActions';
import { RawMaterialEditModal } from '@/components/inventory/RawMaterialEditModal';
import { expandIngredients, sumByMaterial } from '@/lib/recipe-layers';
import IngredientList from './components/IngredientList';
import RecipeLayers from './components/RecipeLayers';
import LayerScopeModal, { type LayerScope } from './components/LayerScopeModal';
import BulkRecipeBar from './components/BulkRecipeBar';
import DeleteRecipesModal from './components/DeleteRecipesModal';
import DuplicateCakeModal from './components/DuplicateCakeModal';
import type { Recipe, Product, RawMaterial, Production, RecipeIngredient } from '@/types/database';

type Tab = 'recipes' | 'production';

type IngCheck = {
  id: string;
  name: string;
  required: number;
  available: number;
  unit: string;
  stockUnit: string;
  ok: boolean;
  unitMismatch: boolean;
};

export default function RecipesPage() {
  const [tab, setTab] = useState<Tab>('recipes');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [productions, setProductions] = useState<Production[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  // Raw material edited in place from a recipe card (unit, stock, price…).
  const [editMaterialId, setEditMaterialId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showRecipeModal, setShowRecipeModal] = useState(false);
  const [showProductionModal, setShowProductionModal] = useState(false);
  const [saving, setSaving] = useState(false);

  const [recipeForm, setRecipeForm] = useState<{
    שם_מתכון: string; מוצר_id: string; כמות_תוצר: number; הערות: string;
    רכיבים: { id?: string; חומר_גלם_id: string; כמות_נדרשת: number; יחידת_מידה: string }[];
    שכבות: { שכבה_id: string; כמות_אצוות: number }[];
  }>({ שם_מתכון: '', מוצר_id: '', כמות_תוצר: 1, הערות: '', רכיבים: [], שכבות: [] });
  // false until migration 079 (שכבות_מתכון) is run.
  const [layersReady, setLayersReady] = useState(true);
  // The new recipe is a layer of this cake.
  const [layerParent, setLayerParent] = useState<Recipe | null>(null);
  const [duplicateCake, setDuplicateCake] = useState<Recipe | null>(null);
  // The recipe being edited was opened as a layer of this cake.
  const [editingInCake, setEditingInCake] = useState<Recipe | null>(null);
  const [sharedWith, setSharedWith] = useState<string[] | null>(null);
  // null → the recipe modal creates a new recipe; an id → it edits that one.
  const [editingRecipeId, setEditingRecipeId] = useState<string | null>(null);
  // Name of the recipe being duplicated (new-recipe modal pre-filled with a copy).
  const [duplicatingFrom, setDuplicatingFrom] = useState<string | null>(null);

  // Managed units list (with hardcoded fallback) + default unit for new rows.
  const { values: unitOptions } = useOptionList('units_of_measure');
  const { config } = useSystemConfig();

  // ── Auto-link recipes → products (preview + confirm) ─────────────────────
  type AutoLinkSafe    = { recipeId: string; recipeName: string; productId: string; productName: string; matchType: 'exact' | 'contains' };
  type AutoLinkCand    = { productId: string; productName: string; matchType: 'exact' | 'contains' };
  type AutoLinkReview  = { recipeId: string; recipeName: string; candidates: AutoLinkCand[] };
  type AutoLinkUnmatch = { recipeId: string; recipeName: string };
  type AutoLinkPreview = {
    safe: AutoLinkSafe[];
    review: AutoLinkReview[];
    unmatched: AutoLinkUnmatch[];
    totals: { unlinkedRecipes: number; activeProducts: number; safe: number; review: number; unmatched: number };
  };
  const [autoLinkOpen, setAutoLinkOpen]       = useState(false);
  const [autoLinkLoading, setAutoLinkLoading] = useState(false);
  const [autoLinkApplying, setAutoLinkApplying] = useState(false);
  const [autoLinkPreview, setAutoLinkPreview] = useState<AutoLinkPreview | null>(null);
  const [autoLinkChecked, setAutoLinkChecked] = useState<Set<string>>(new Set());

  const openAutoLink = async () => {
    setAutoLinkOpen(true);
    setAutoLinkLoading(true);
    setAutoLinkPreview(null);
    try {
      const res = await fetch('/api/recipes/auto-link-preview');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שגיאה בטעינת הצעות שיוך');
      setAutoLinkPreview(json as AutoLinkPreview);
      setAutoLinkChecked(new Set((json.safe ?? []).map((r: AutoLinkSafe) => r.recipeId)));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בטעינת הצעות שיוך');
      setAutoLinkOpen(false);
    } finally {
      setAutoLinkLoading(false);
    }
  };

  const applyAutoLink = async () => {
    if (!autoLinkPreview) return;
    const pairs = autoLinkPreview.safe
      .filter(r => autoLinkChecked.has(r.recipeId))
      .map(r => ({ recipeId: r.recipeId, productId: r.productId }));
    if (pairs.length === 0) {
      toast('לא נבחרו זוגות לאישור', { icon: 'ℹ️' });
      return;
    }
    setAutoLinkApplying(true);
    try {
      const res = await fetch('/api/recipes/auto-link-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairs }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שגיאה בשיוך');
      const reviewCount = autoLinkPreview.review.length;
      toast.success(`נשייכו ${json.linked} מתכונים · ${json.skipped?.length ?? 0} דולגו · ${reviewCount} ממתינים לבדיקה ידנית`);
      setAutoLinkOpen(false);
      setAutoLinkPreview(null);
      fetchAll();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשיוך');
    } finally {
      setAutoLinkApplying(false);
    }
  };

  const toggleAutoLinkRow = (recipeId: string) => {
    setAutoLinkChecked(prev => {
      const next = new Set(prev);
      if (next.has(recipeId)) next.delete(recipeId); else next.add(recipeId);
      return next;
    });
  };

  // ── Manual per-recipe link modal ──────────────────────────────────────
  // Primary workflow: pick one recipe → pick a target TYPE → pick the
  // matching row. PATCH /api/recipes/[id] validates and writes the new
  // polymorphic columns (production_target_type / production_target_id).
  const [linkRecipeId, setLinkRecipeId]             = useState<string | null>(null);
  const [linkTargetType, setLinkTargetType]         = useState<'sale_product' | 'petit_four'>('sale_product');
  const [linkSelectedTargetId, setLinkSelectedTargetId] = useState<string>('');
  const [linkSaving, setLinkSaving]                 = useState(false);
  const [petitFourTypes, setPetitFourTypes]         = useState<{ id: string; שם_פטיפור: string; פעיל?: boolean }[]>([]);
  const linkRecipe = recipes.find(r => r.id === linkRecipeId) || null;

  // Load active petit-four types alongside the existing fetches so the
  // picker can render them without an extra round-trip on modal open.
  useEffect(() => {
    fetch('/api/petit-four-types?active=true')
      .then(r => r.json())
      .then(({ data }) => setPetitFourTypes(Array.isArray(data) ? data.filter((p: { פעיל?: boolean }) => p.פעיל !== false) : []))
      .catch(() => {});
  }, []);

  const openLinkModal = (
    recipeId: string,
    currentTargetType: 'sale_product' | 'petit_four' | null,
    currentTargetId: string | null,
  ) => {
    setLinkRecipeId(recipeId);
    setLinkTargetType(currentTargetType ?? 'sale_product');
    setLinkSelectedTargetId(currentTargetId ?? '');
  };

  const saveLink = async () => {
    if (!linkRecipeId || !linkSelectedTargetId) {
      toast.error('יש לבחור יעד לפני שמירה');
      return;
    }
    setLinkSaving(true);
    try {
      const res = await fetch(`/api/recipes/${linkRecipeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          production_target_type: linkTargetType,
          production_target_id:   linkSelectedTargetId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'שגיאה בשיוך');
      toast.success(linkTargetType === 'petit_four' ? 'המתכון שויך לסוג פטיפור' : 'המתכון שויך למוצר');
      setLinkRecipeId(null);
      setLinkSelectedTargetId('');
      fetchAll();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה בשיוך');
    } finally {
      setLinkSaving(false);
    }
  };

  const today = new Date().toISOString().split('T')[0];
  const [productionForm, setProductionForm] = useState({
    מתכון_id: '',
    כמות_שיוצרה: 1,
    תאריך_ייצור: today,
    הערות: '',
  });

  // silent = refresh in place: the list stays on screen, open and scrolled where it was.
  const fetchAll = (silent = false) => {
    if (!silent) setLoading(true);
    return Promise.all([
      fetch('/api/recipes').then(r => r.json()),
      fetch('/api/production').then(r => r.json()),
      fetch('/api/products?active=true').then(r => r.json()),
      fetch('/api/inventory').then(r => r.json()),
    ]).then(([rec, prod, p, mat]) => {
      setRecipes(rec.data || []);
      setLayersReady(rec.layersReady !== false);
      setProductions(prod.data || []);
      setProducts(p.data || []);
      setMaterials(mat.data || []);
    }).catch(() => { toast.error('טעינת המתכונים נכשלה'); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchAll(); }, []);

  // ── List: search + collapsed rows ───────────────────────────────────────
  const [search, setSearch] = useState('');
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  // ?open=<id> (from /costs) — expand that recipe and scroll to it once loaded.
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open');
    if (id) setFocusId(id);
  }, []);
  useEffect(() => {
    if (!focusId || loading || !recipes.some(r => r.id === focusId)) return;
    // A layer is shown inside its cake — open the cake, then the layer.
    const parent = recipes.find(r => r.שכבות?.some(l => l.שכבה_id === focusId));
    const target = parent ? `${parent.id}:${focusId}` : focusId;
    setSearch('');
    setOpenIds(prev => { const next = new Set(prev).add(target); if (parent) next.add(parent.id); return next; });
    setTimeout(() => document.getElementById(`recipe-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    setFocusId(null);
  }, [focusId, loading, recipes]);

  const toggleOpen = (id: string) => setOpenIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const recipesById = useMemo(() => new Map(recipes.map(r => [r.id, r])), [recipes]);
  /** layer id → the cakes it is part of. */
  const parentsOf = useMemo(() => {
    const m = new Map<string, Recipe[]>();
    for (const r of recipes) for (const l of r.שכבות ?? []) m.set(l.שכבה_id, [...(m.get(l.שכבה_id) ?? []), r]);
    return m;
  }, [recipes]);

  // Alphabetical, recipes with layers first. A recipe that is a layer is shown
  // inside its cake only. The search matches the recipe, its layers and any
  // ingredient of either.
  const { visibleRecipes, topLevelCount, cakeCount } = useMemo(() => {
    const q = search.trim();
    const matches = (r: Recipe) => r.שם_מתכון.includes(q)
      || (r.רכיבי_מתכון ?? []).some(i => (i.מלאי_חומרי_גלם?.שם_חומר_גלם ?? '').includes(q));
    const isCake = (r: Recipe) => !!r.שכבות?.length;
    const topLevel = recipes.filter(r => !parentsOf.has(r.id));
    const visible = topLevel
      .filter(r => !q || matches(r) || (r.שכבות ?? []).some(l => { const x = recipesById.get(l.שכבה_id); return !!x && matches(x); }))
      .sort((a, b) => Number(isCake(b)) - Number(isCake(a)) || a.שם_מתכון.localeCompare(b.שם_מתכון, 'he'));
    return { visibleRecipes: visible, topLevelCount: topLevel.length, cakeCount: visible.filter(isCake).length };
  }, [recipes, recipesById, parentsOf, search]);

  // ── Recipe form helpers ─────────────────────────────────────────────────

  const addIngredient = () => {
    setRecipeForm(prev => ({
      ...prev,
      רכיבים: [...prev.רכיבים, { חומר_גלם_id: '', כמות_נדרשת: 0, יחידת_מידה: config.default_unit_of_measure || 'ק"ג' }],
    }));
  };

  const updateIngredient = (idx: number, field: string, value: string | number) => {
    setRecipeForm(prev => {
      const ingredients = [...prev.רכיבים];
      ingredients[idx] = { ...ingredients[idx], [field]: value };
      if (field === 'חומר_גלם_id') {
        const mat = materials.find(m => m.id === value);
        if (mat) ingredients[idx].יחידת_מידה = mat.יחידת_מידה;
      }
      return { ...prev, רכיבים: ingredients };
    });
  };

  const openNewRecipe = () => {
    setEditingRecipeId(null);
    setDuplicatingFrom(null);
    setLayerParent(null);
    setRecipeForm({ שם_מתכון: '', מוצר_id: '', כמות_תוצר: 1, הערות: '', רכיבים: [], שכבות: [] });
    setShowRecipeModal(true);
  };

  // A new recipe created straight inside a cake, as one of its layers.
  const openNewLayer = (parent: Recipe) => {
    openNewRecipe();
    setLayerParent(parent);
  };

  const updateLayer = (idx: number, patch: Partial<{ שכבה_id: string; כמות_אצוות: number }>) =>
    setRecipeForm(prev => ({ ...prev, שכבות: prev.שכבות.map((l, i) => (i === idx ? { ...l, ...patch } : l)) }));

  // Duplicate = the new-recipe form pre-filled with a copy (no product link,
  // ingredient row ids dropped) — nothing is saved until the user clicks save.
  // A cake is copied on the server instead, together with all of its layers.
  const openDuplicateRecipe = (r: Recipe) => {
    if (r.שכבות?.length) { setDuplicateCake(r); return; }
    const ings = (r as Recipe & { רכיבי_מתכון?: RecipeIngredient[] }).רכיבי_מתכון ?? [];
    setEditingRecipeId(null);
    setDuplicatingFrom(r.שם_מתכון);
    setLayerParent(null);
    setRecipeForm({
      שם_מתכון: `${r.שם_מתכון} (עותק)`,
      מוצר_id: '',
      כמות_תוצר: Number(r.כמות_תוצר) || 1,
      הערות: r.הערות || '',
      רכיבים: ings.map(i => ({
        חומר_גלם_id: i.חומר_גלם_id || '',
        כמות_נדרשת: Number(i.כמות_נדרשת) || 0,
        יחידת_מידה: i.יחידת_מידה,
      })),
      שכבות: [],
    });
    setShowRecipeModal(true);
  };

  const openEditRecipe = (r: Recipe, cake?: Recipe) => {
    setEditingInCake(cake ?? null);
    const ings = (r as Recipe & { רכיבי_מתכון?: RecipeIngredient[] }).רכיבי_מתכון ?? [];
    setEditingRecipeId(r.id);
    setDuplicatingFrom(null);
    setLayerParent(null);
    setRecipeForm({
      שם_מתכון: r.שם_מתכון,
      מוצר_id: '',
      כמות_תוצר: Number(r.כמות_תוצר) || 1,
      הערות: r.הערות || '',
      רכיבים: ings.map(i => ({
        id: i.id,
        חומר_גלם_id: i.חומר_גלם_id || '',
        כמות_נדרשת: Number(i.כמות_נדרשת) || 0,
        יחידת_מידה: i.יחידת_מידה,
      })),
      שכבות: (r.שכבות ?? []).map(l => ({ ...l })),
    });
    setShowRecipeModal(true);
  };

  const handleSaveRecipe = async (scope?: LayerScope) => {
    if (!recipeForm.שם_מתכון.trim()) { toast.error('שם מתכון הוא שדה חובה'); return; }
    const chosenLayers = recipeForm.שכבות.filter(l => l.שכבה_id);
    if (chosenLayers.some(l => !(l.כמות_אצוות > 0))) { toast.error('כמות השכבה חייבת להיות גדולה מאפס'); return; }
    setSaving(true);
    try {
      const res = editingRecipeId
        ? await fetch(`/api/recipes/${editingRecipeId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              שם_מתכון: recipeForm.שם_מתכון,
              כמות_תוצר: recipeForm.כמות_תוצר,
              הערות: recipeForm.הערות,
              רכיבים: recipeForm.רכיבים,
              // A layer has no layers of its own; its edit applies to this cake unless 'all' is chosen.
              ...(editingInCake ? { בתוך_מתכון_id: editingInCake.id, היקף: scope } : { שכבות: chosenLayers }),
            }),
          })
        : await fetch('/api/recipes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...recipeForm, שכבות: chosenLayers, הורה_id: layerParent?.id ?? null }),
          });
      const json = await res.json();
      if (json.code === 'layer_shared') { setSharedWith(json.others); return; }
      setSharedWith(null);
      if (!res.ok) throw new Error(json.error);
      toast.success(editingRecipeId ? 'המתכון עודכן' : duplicatingFrom ? 'המתכון שוכפל' : layerParent ? 'השכבה נוספה' : 'מתכון נשמר');
      setShowRecipeModal(false);
      await fetchAll(true);
      // A new recipe opens right away, so its quantities can be adjusted in place.
      if (!editingRecipeId && json.data?.id) setFocusId(json.data.id);
      else if (editingInCake && json.id !== editingRecipeId) setFocusId(json.id);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה');
    } finally {
      setSaving(false);
    }
  };

  // ── Selection and delete ────────────────────────────────────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [toDelete, setToDelete] = useState<Recipe[]>([]);
  // Resolved from the current list, so a deleted recipe — or one that became a layer — drops out.
  const selectedRecipes = useMemo(
    () => recipes.filter(r => selectedIds.has(r.id) && !parentsOf.has(r.id)),
    [recipes, selectedIds, parentsOf],
  );
  const allVisibleSelected = visibleRecipes.length > 0 && visibleRecipes.every(r => selectedIds.has(r.id));
  const setSelected = (ids: string[], on: boolean) => setSelectedIds(prev => {
    const next = new Set(prev);
    ids.forEach(id => { if (on) next.add(id); else next.delete(id); });
    return next;
  });
  const canCombine = layersReady && selectedRecipes.length > 1 && selectedRecipes.every(r => !r.שכבות?.length);
  const combineSelected = () => {
    openNewRecipe();
    setRecipeForm(prev => ({ ...prev, שכבות: selectedRecipes.map(r => ({ שכבה_id: r.id, כמות_אצוות: 1 })) }));
  };

  // ── Production form helpers ─────────────────────────────────────────────

  // A fresh id per opening of the production modal — stable across retries
  // of the same submit (network error → operator clicks again) so the
  // server recognizes a resubmission and never double-deducts raw
  // materials / double-adds finished stock.
  const productionRequestIdRef = useRef(`prod_${Date.now()}_${Math.random().toString(36).slice(2)}`);

  function openProductionModal(recipeId?: string) {
    productionRequestIdRef.current = `prod_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    setProductionForm({
      מתכון_id: recipeId || '',
      כמות_שיוצרה: 1,
      תאריך_ייצור: today,
      הערות: '',
    });
    setShowProductionModal(true);
  }

  // Resolve selected recipe object (used for stock check and display)
  const selectedRecipe = useMemo(
    () => recipes.find(r => r.id === productionForm.מתכון_id) ?? null,
    [recipes, productionForm.מתכון_id],
  );

  // Live stock check — runs whenever recipe or batch count changes
  const ingredientChecks = useMemo<IngCheck[]>(() => {
    if (!selectedRecipe) return [];
    const ings = sumByMaterial(expandIngredients(selectedRecipe, recipesById));
    const batches = productionForm.כמות_שיוצרה || 1;
    return ings.map(ing => {
      const mat = materials.find(m => m.id === ing.חומר_גלם_id);
      const required = ing.כמות_נדרשת * batches;
      const available = mat ? Number(mat.כמות_במלאי) || 0 : 0;
      const unitMismatch = !!(mat && ing.יחידת_מידה !== mat.יחידת_מידה);
      return {
        id: ing.id,
        name: (ing.מלאי_חומרי_גלם as { שם_חומר_גלם?: string } | undefined)?.שם_חומר_גלם || '-',
        required,
        available,
        unit: ing.יחידת_מידה,
        stockUnit: mat?.יחידת_מידה ?? ing.יחידת_מידה,
        ok: !unitMismatch && required <= available,
        unitMismatch,
      };
    });
  }, [selectedRecipe, recipesById, materials, productionForm.כמות_שיוצרה]);

  const canProduce =
    productionForm.מתכון_id !== '' &&
    productionForm.כמות_שיוצרה > 0 &&
    ingredientChecks.length > 0 &&
    ingredientChecks.every(c => c.ok);

  const hasProblems = ingredientChecks.some(c => !c.ok);

  const handleProduction = async () => {
    if (!productionForm.מתכון_id || productionForm.כמות_שיוצרה <= 0) {
      toast.error('בחר מתכון וכמות');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/production', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...productionForm, clientRequestId: productionRequestIdRef.current }),
      });
      const json = await res.json();
      if (res.status === 422) {
        const msgs = [...(json.insufficiency ?? []), ...(json.unitMismatch ?? [])];
        msgs.forEach(m => toast.error(m, { duration: 6000 }));
        return;
      }
      if (!res.ok) throw new Error(json.error);
      toast.success('ייצור נרשם ומלאי עודכן');
      setShowProductionModal(false);
      fetchAll();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'שגיאה');
    } finally {
      setSaving(false);
    }
  };

  // ── Misc ────────────────────────────────────────────────────────────────

  const tabs = [
    { key: 'recipes' as Tab, label: 'מתכונים' },
    { key: 'production' as Tab, label: 'ייצור' },
  ];

  const handleExport = () => {
    exportToCsv('מתכונים.csv',
      ['שם מתכון', 'מוצר', 'כמות תוצר', 'הערות'],
      recipes.map(r => [
        r.שם_מתכון,
        (r as Recipe & { מוצרים_למכירה?: { שם_מוצר: string } }).מוצרים_למכירה?.שם_מוצר || '',
        r.כמות_תוצר,
        r.הערות || '',
      ]),
    );
  };

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex items-center gap-3 flex-wrap">
        {tabs.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className="px-4 py-2 rounded-lg text-sm font-medium transition-all"
            style={tab === t.key
              ? { backgroundColor: '#8B5E34', color: '#FFFFFF' }
              : { backgroundColor: '#FFFFFF', color: '#6B4A2D', border: '1px solid #E7D2A6' }}>
            {t.label}
          </button>
        ))}
        {tab === 'recipes' && (
          <button onClick={handleExport}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border bg-white hover:bg-[#FAF7F2] transition-all"
            style={{ borderColor: '#D8CCBA', color: '#8B5E34' }}>
            <IconExport className="w-3.5 h-3.5" />
            ייצוא לאקסל
          </button>
        )}
        {tab === 'recipes' && (
          // Secondary action — main workflow is manual per-recipe linking.
          // Tooltip + helper toast inside the modal explain when it's safe
          // to use this shortcut.
          <button onClick={openAutoLink}
            className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-lg border bg-transparent hover:bg-[#FAF7F2] transition-all opacity-75 hover:opacity-100"
            style={{ borderColor: '#E7D2A6', color: '#9B7A5A' }}
            title="אופציונלי — מתאים רק כששמות המתכונים והמוצרים זהים וברורים.">
            שייכי אוטומטית לפי שמות
          </button>
        )}
        <Link href="/costs" className="text-xs font-medium underline" style={{ color: '#8B5E34' }}>
          עלויות מוצרים ←
        </Link>
        <div className="mr-auto">
          {tab === 'recipes'
            ? <Button size="sm" onClick={openNewRecipe}>+ מתכון חדש</Button>
            : <Button size="sm" onClick={() => openProductionModal()}>+ רשום ייצור</Button>}
        </div>
      </div>

      {loading ? <PageLoading /> : (
        <>
          {/* ── Recipes tab ──────────────────────────────────────────────── */}
          {tab === 'recipes' && (
            recipes.length === 0
              ? <EmptyState title="אין מתכונים" action={<Button onClick={openNewRecipe}>+ מתכון חדש</Button>} />
              : (
                <div className="space-y-3">
                  <BulkRecipeBar
                    selected={selectedRecipes}
                    onClear={() => setSelectedIds(new Set())}
                    onDelete={() => setToDelete(selectedRecipes)}
                    onCombine={canCombine ? combineSelected : undefined}
                    onUpdated={() => fetchAll(true)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: '#6B4A2D' }}>
                      <input type="checkbox" className="w-4 h-4" checked={allVisibleSelected} disabled={!visibleRecipes.length}
                        onChange={e => setSelected(visibleRecipes.map(r => r.id), e.target.checked)} />
                      בחירת הכול
                    </label>
                    <div className="relative">
                      <Search className="w-4 h-4 absolute top-1/2 -translate-y-1/2 right-2.5 pointer-events-none" style={{ color: '#9B7A5A' }} />
                      <input
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="חיפוש מתכון, שכבה או חומר גלם…"
                        aria-label="חיפוש מתכון"
                        className="pr-8 pl-3 py-1.5 text-sm rounded-lg border border-[#E8DED2] bg-white focus:outline-none focus:border-[#C9A46A] w-64 max-w-full"
                      />
                    </div>
                    <span className="text-xs" style={{ color: '#9B7A5A' }}>
                      {search.trim() ? `${visibleRecipes.length} מתוך ${topLevelCount} מתכונים` : `${topLevelCount} מתכונים`}
                    </span>
                    <div className="mr-auto flex gap-1.5">
                      <button type="button" onClick={() => setOpenIds(new Set(visibleRecipes.map(r => r.id)))}
                        className="text-xs px-2.5 py-1 rounded-lg border bg-white hover:bg-[#FAF7F2]" style={{ borderColor: '#E7D2A6', color: '#8B5E34' }}>
                        פתחי הכל
                      </button>
                      <button type="button" onClick={() => setOpenIds(new Set())}
                        className="text-xs px-2.5 py-1 rounded-lg border bg-white hover:bg-[#FAF7F2]" style={{ borderColor: '#E7D2A6', color: '#8B5E34' }}>
                        סגרי הכל
                      </button>
                    </div>
                  </div>

                  {!layersReady && (
                    <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: '#FBF0E4', color: '#8B5E34', border: '1px solid #EDCF98' }}>
                      כדי להשתמש בשכבות (מתכון בתוך מתכון) יש להריץ את מיגרציה 079 ב-Supabase.
                    </p>
                  )}

                  {visibleRecipes.length === 0 ? (
                    <p className="text-sm py-8 text-center" style={{ color: '#9B7A5A' }}>לא נמצאו מתכונים שמתאימים לחיפוש.</p>
                  ) : (
                  <div className="rounded-xl bg-white overflow-hidden" style={{ border: '1px solid #E8DED2' }}>
                  {visibleRecipes.map((r, index) => {
                    const layerCount = r.שכבות?.length ?? 0;
                    const sectionTitle = cakeCount === 0 ? null
                      : index === 0 ? `מתכונים עם שכבות (${cakeCount})`
                        : index === cakeCount ? `מתכונים בודדים (${visibleRecipes.length - cakeCount})` : null;
                    const ings = (r as Recipe & { רכיבי_מתכון?: RecipeIngredient[] }).רכיבי_מתכון ?? [];
                    const targetType = (r as Recipe & { production_target_type?: 'sale_product' | 'petit_four' | null }).production_target_type ?? null;
                    const targetId   = (r as Recipe & { production_target_id?: string | null }).production_target_id ?? null;
                    const linkedSaleProduct = targetType === 'sale_product' && targetId
                      ? products.find(p => p.id === targetId) ?? null
                      : null;
                    const linkedPetitFour   = targetType === 'petit_four' && targetId
                      ? petitFourTypes.find(p => p.id === targetId) ?? null
                      : null;
                    const isLinked = !!(linkedSaleProduct || linkedPetitFour);
                    const linkedLabel = linkedSaleProduct
                      ? `מוצר למכירה: ${linkedSaleProduct.שם_מוצר}`
                      : linkedPetitFour
                        ? `סוג פטיפור: ${linkedPetitFour.שם_פטיפור}`
                        : null;
                    const isOpen = openIds.has(r.id);
                    return (
                      <div key={r.id} id={`recipe-${r.id}`} className="border-b last:border-b-0 scroll-mt-20" style={{ borderColor: '#F0E8DA' }}>
                        {sectionTitle && (
                          <h3 className="px-4 py-2 text-xs font-bold" style={{ backgroundColor: '#F5ECD8', color: '#6B4A2D' }}>{sectionTitle}</h3>
                        )}
                        <div className="flex items-stretch hover:bg-[#FDFBF7] transition-colors" style={isOpen || selectedIds.has(r.id) ? { backgroundColor: '#FAF7F0' } : undefined}>
                        <label className="flex items-center pr-4 pl-1 cursor-pointer">
                          <input type="checkbox" className="w-4 h-4" checked={selectedIds.has(r.id)} aria-label={`בחירת ${r.שם_מתכון}`}
                            onChange={e => setSelected([r.id], e.target.checked)} />
                        </label>
                        <button
                          type="button"
                          onClick={() => toggleOpen(r.id)}
                          aria-expanded={isOpen}
                          className="flex-1 min-w-0 flex items-center gap-3 pr-2 pl-4 py-3 text-right"
                        >
                          <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} style={{ color: '#8B5E34' }} />
                          {layerCount > 0 && <Layers className="w-4 h-4 shrink-0" style={{ color: '#C9A46A' }} aria-hidden />}
                          <span className="font-semibold flex-1 min-w-0 truncate" style={{ color: '#2B1A10' }}>{r.שם_מתכון}</span>
                          <span className="text-[11px] hidden sm:inline" style={{ color: '#9B7A5A' }}>
                            {layerCount > 0 && `${layerCount} שכבות · `}{(ings.length > 0 || layerCount === 0) && `${ings.length} חומרי גלם · `}{r.כמות_תוצר} יחידות
                          </span>
                          {!isLinked && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded-full shrink-0" style={{ backgroundColor: '#FBF0E4', color: '#8B5E34' }}>
                              לא משויך
                            </span>
                          )}
                        </button>
                        </div>
                        {isOpen && (
                        <div className="px-4 pb-4 pt-2">
                        <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                          <p className="text-xs" style={{ color: '#9B7A5A' }}>
                            יוצא מהמתכון: {r.כמות_תוצר} יחידות
                            {' · '}
                            <Link href={`/costs?q=${encodeURIComponent(r.שם_מתכון)}`} className="underline font-medium" style={{ color: '#8B5E34' }}>
                              לעלות המוצר ←
                            </Link>
                          </p>
                          <div className="flex items-start gap-1">
                            <button
                              type="button"
                              onClick={() => openProductionModal(r.id)}
                              className="text-xs px-2.5 py-1.5 rounded-lg border font-medium transition-colors hover:bg-amber-50"
                              style={{ borderColor: '#C9A46A', color: '#8B5E34', backgroundColor: '#FAF7F0' }}
                              title="הפק ייצור"
                            >
                              הפק ייצור
                            </button>
                            <ActionBtn title="עריכת מתכון" onClick={() => openEditRecipe(r)} icon={<IconEdit className="w-4 h-4" />} />
                            <ActionBtn title={layerCount > 0 ? 'שכפול המתכון עם כל השכבות' : 'שכפול מתכון'} onClick={() => openDuplicateRecipe(r)} icon={<Copy className="w-4 h-4" />} />
                            <ActionBtn title="מחיקה" variant="danger" onClick={() => setToDelete([r])} icon={<IconTrash className="w-4 h-4" />} />
                          </div>
                        </div>

                        {/* ── Production-target link row ────────────────────
                            Every recipe card surfaces its target so the
                            operator always knows whether production will
                            close the loop (and to WHICH inventory table). */}
                        <div
                          className="flex items-center justify-between gap-2 mb-3 px-2.5 py-2 rounded-lg border"
                          style={isLinked
                            ? { backgroundColor: '#EAF0E7', borderColor: '#B8D5A8', color: '#33623A' }
                            : { backgroundColor: '#FBF0E4', borderColor: '#EDCF98', color: '#8B5E34' }}
                        >
                          <div className="text-[12px] leading-snug">
                            <span className="font-bold">משויך לייצור: </span>
                            {linkedLabel ? (
                              <span className="font-semibold">{linkedLabel}</span>
                            ) : (
                              <span>לא משויך — ייצור לא יעדכן מלאי מוגמר</span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => openLinkModal(r.id, targetType, targetId)}
                            className="text-[11.5px] px-2.5 py-1 rounded-md font-bold text-white shrink-0"
                            style={{ backgroundColor: isLinked ? '#7A4820' : '#A8442D' }}
                          >
                            {isLinked ? 'שני שיוך' : 'שייכי למלאי'}
                          </button>
                        </div>

                        {layersReady && (
                          <RecipeLayers
                            parent={r}
                            recipesById={recipesById}
                            parentsOf={parentsOf}
                            materials={materials}
                            openIds={openIds}
                            onToggle={toggleOpen}
                            onEditRecipe={openEditRecipe}
                            onNewLayer={openNewLayer}
                            onEditMaterial={setEditMaterialId}
                            onChanged={() => fetchAll(true)}
                            onLayerSaved={async (layerId, savedId) => { await fetchAll(true); if (savedId !== layerId) setFocusId(savedId); }}
                          />
                        )}

                        {(ings.length > 0 || layerCount === 0) && (
                          <IngredientList
                            recipe={r}
                            title={layerCount > 0 ? 'חומרי גלם נוספים (לא חלק משכבה)' : 'חומרי גלם במתכון'}
                            materials={materials}
                            onEditMaterial={setEditMaterialId}
                            onSaved={() => fetchAll(true)}
                          />
                        )}
                        </div>
                        )}
                      </div>
                    );
                  })}
                  </div>
                  )}
                </div>
              )
          )}

          {/* ── Production tab ───────────────────────────────────────────── */}
          {tab === 'production' && (
            productions.length === 0
              ? <EmptyState title="אין רשומות ייצור" action={<Button onClick={() => openProductionModal()}>+ רשום ייצור</Button>} />
              : (
                <Card className="p-0 overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr style={{ backgroundColor: '#FAF7F0', borderBottom: '1px solid #E7D2A6' }}>
                        {['מתכון / מוצר', 'כמות / אצוות', 'תאריך', 'הערות'].map(h => (
                          <th key={h} className="px-4 py-3 text-right text-xs font-semibold" style={{ color: '#6B4A2D' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {productions.map(p => {
                        const label = p.מתכונים?.שם_מתכון
                          || (p as Production & { מוצרים_למכירה?: { שם_מוצר: string } }).מוצרים_למכירה?.שם_מוצר
                          || '-';
                        const batchLabel = p.מתכון_id
                          ? `${p.כמות_שיוצרה} אצווה${p.כמות_שיוצרה !== 1 ? 'ות' : ''}`
                          : String(p.כמות_שיוצרה);
                        return (
                          <tr key={p.id} className="border-b" style={{ borderColor: '#F5ECD8' }}>
                            <td className="px-4 py-3 font-medium">{label}</td>
                            <td className="px-4 py-3">{batchLabel}</td>
                            <td className="px-4 py-3" style={{ color: '#6B4A2D' }}>{p.תאריך_ייצור}</td>
                            <td className="px-4 py-3 text-xs" style={{ color: '#6B4A2D' }}>{p.הערות || '-'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </Card>
              )
          )}
        </>
      )}

      {/* ── Recipe modal ──────────────────────────────────────────────────── */}
      <Modal open={showRecipeModal} onClose={() => setShowRecipeModal(false)} title={editingRecipeId ? 'עריכת מתכון' : duplicatingFrom ? 'שכפול מתכון' : layerParent ? `שכבה חדשה ב${layerParent.שם_מתכון}` : 'מתכון חדש'} size="lg">
        <div className="space-y-4">
          {duplicatingFrom && (
            <p className="text-[12px] px-3 py-2 rounded-lg" style={{ backgroundColor: '#FAF7F0', color: '#6B4A2D', border: '1px solid #E8DED2' }}>
              עותק של <strong style={{ color: '#2B1A10' }}>{duplicatingFrom}</strong> — אפשר לשנות שם, כמויות ורכיבים לפני השמירה. המתכון המקורי לא משתנה.
            </p>
          )}
          <div className="grid grid-cols-2 gap-4">
            <Input label="שם מתכון *" value={recipeForm.שם_מתכון}
              onChange={e => setRecipeForm(p => ({ ...p, שם_מתכון: e.target.value }))} />
            {!editingRecipeId && !layerParent && <div>
              <Combobox label="משויך למוצר למכירה" value={recipeForm.מוצר_id}
                onChange={v => setRecipeForm(p => ({ ...p, מוצר_id: v }))}
                options={products.map(p => ({ value: p.id, label: p.שם_מוצר, searchText: productSearchText(p.שם_מוצר, p.sku), hint: p.sku || undefined }))}
                placeholder="ללא שיוך" searchPlaceholder="חיפוש מוצר..." emptyText="לא נמצאו מוצרים" />
              <p className="text-[11.5px] mt-1" style={{ color: '#8A7664' }}>
                שיוך זה מאפשר לרישום ייצור להוסיף מלאי למוצר המוגמר.
              </p>
            </div>}
            <Input label="כמות תוצר לאצווה" type="number" value={recipeForm.כמות_תוצר}
              onChange={e => setRecipeForm(p => ({ ...p, כמות_תוצר: Number(e.target.value) }))} min={1} />
            <Textarea label="הערות" value={recipeForm.הערות}
              onChange={e => setRecipeForm(p => ({ ...p, הערות: e.target.value }))} rows={1} />
          </div>

          {/* Layers — a recipe that is itself a layer can't have any. */}
          {layersReady && !layerParent && !duplicatingFrom && !(editingRecipeId && parentsOf.has(editingRecipeId)) && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-medium" style={{ color: '#2B1A10' }}>שכבות — מתכונים בתוך המתכון</span>
                <Button size="sm" variant="outline" type="button"
                  onClick={() => setRecipeForm(p => ({ ...p, שכבות: [...p.שכבות, { שכבה_id: '', כמות_אצוות: 1 }] }))}>
                  + הוסף שכבה
                </Button>
              </div>
              <p className="text-[11.5px] mb-2" style={{ color: '#8A7664' }}>
                בחרי מתכון קיים לכל שכבה, וכמה ממנו נכנס: 1 = הכמות כמו במתכון, 0.5 = חצי. שכבה חדשה אפשר להוסיף גם מתוך כרטיס המתכון.
              </p>
              {recipeForm.שכבות.map((l, idx) => (
                <div key={idx} className="grid grid-cols-4 gap-2 mb-2">
                  <div className="col-span-2">
                    <Combobox value={l.שכבה_id}
                      onChange={v => updateLayer(idx, { שכבה_id: v })}
                      options={recipes
                        .filter(x => x.id !== editingRecipeId && !x.שכבות?.length && (x.id === l.שכבה_id || !recipeForm.שכבות.some(o => o.שכבה_id === x.id)))
                        .map(x => ({ value: x.id, label: x.שם_מתכון }))}
                      placeholder="בחר מתכון לשכבה..." searchPlaceholder="חיפוש מתכון..." emptyText="לא נמצאו מתכונים" />
                  </div>
                  <Input type="number" value={l.כמות_אצוות} aria-label={`כמות שכבה ${idx + 1}`}
                    onChange={e => updateLayer(idx, { כמות_אצוות: Number(e.target.value) })} min={0} step="any" />
                  <button type="button" aria-label={`הסרת שכבה ${idx + 1}`} title="הסרה מהמתכון (השכבה עצמה לא נמחקת)"
                    onClick={() => setRecipeForm(p => ({ ...p, שכבות: p.שכבות.filter((_, i) => i !== idx) }))}
                    className="text-red-500 justify-self-start text-lg leading-none">×</button>
                </div>
              ))}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium" style={{ color: '#2B1A10' }}>{recipeForm.שכבות.length ? 'חומרי גלם נוספים (לא חלק משכבה)' : 'רכיבים לאצווה אחת'}</span>
              <Button size="sm" variant="outline" type="button" onClick={addIngredient}>+ הוסף רכיב</Button>
            </div>
            {recipeForm.רכיבים.map((ing, idx) => (
              <div key={ing.id ?? `new-${idx}`} className="grid grid-cols-4 gap-2 mb-2">
                <div className="col-span-2">
                  <Combobox value={ing.חומר_גלם_id}
                    onChange={v => updateIngredient(idx, 'חומר_גלם_id', v)}
                    options={materials.map(m => ({ value: m.id, label: m.שם_חומר_גלם }))}
                    placeholder="בחר חומר גלם..." searchPlaceholder="חיפוש חומר גלם..." emptyText="לא נמצאו חומרי גלם" />
                </div>
                <Input type="number" value={ing.כמות_נדרשת}
                  onChange={e => updateIngredient(idx, 'כמות_נדרשת', Number(e.target.value))}
                  min={0} step={0.001} placeholder="כמות" />
                <div className="flex items-center gap-1">
                  <Select value={ing.יחידת_מידה}
                    onChange={e => updateIngredient(idx, 'יחידת_מידה', e.target.value)}>
                    {(ing.יחידת_מידה && !unitOptions.includes(ing.יחידת_מידה)
                      ? [...unitOptions, ing.יחידת_מידה]
                      : unitOptions
                    ).map(u => <option key={u} value={u}>{u}</option>)}
                  </Select>
                  <button type="button"
                    onClick={() => setRecipeForm(p => ({ ...p, רכיבים: p.רכיבים.filter((_, i) => i !== idx) }))}
                    className="text-red-500 flex-shrink-0 text-lg leading-none">×</button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex gap-3 justify-end pt-2">
            <Button variant="outline" onClick={() => setShowRecipeModal(false)}>ביטול</Button>
            <Button onClick={() => void handleSaveRecipe()} loading={saving}>{editingRecipeId ? 'שמור שינויים' : 'שמור מתכון'}</Button>
          </div>
        </div>
      </Modal>

      <RawMaterialEditModal
        materialId={editMaterialId}
        onClose={() => setEditMaterialId(null)}
        onSaved={() => fetchAll(true)}
      />

      <DeleteRecipesModal
        recipes={toDelete}
        onClose={() => setToDelete([])}
        onDone={async () => { setToDelete([]); await fetchAll(true); }}
      />

      <LayerScopeModal
        others={sharedWith}
        cakeName={editingInCake?.שם_מתכון ?? ''}
        saving={saving}
        onChoose={scope => void handleSaveRecipe(scope)}
        onClose={() => { if (!saving) setSharedWith(null); }}
      />

      <DuplicateCakeModal
        source={duplicateCake}
        onClose={() => setDuplicateCake(null)}
        onDone={async id => { setDuplicateCake(null); await fetchAll(true); setFocusId(id); }}
      />

      {/* ── Production modal ──────────────────────────────────────────────── */}
      <Modal open={showProductionModal} onClose={() => setShowProductionModal(false)} title="רישום ייצור" size="lg">
        <div className="space-y-4" dir="rtl">

          {/* Recipe selector */}
          <Combobox
            label="מתכון *"
            value={productionForm.מתכון_id}
            onChange={v => setProductionForm(p => ({ ...p, מתכון_id: v }))}
            options={recipes.map(r => ({ value: r.id, label: r.שם_מתכון }))}
            placeholder="בחר מתכון..."
            searchPlaceholder="חיפוש מתכון..."
            emptyText="לא נמצאו מתכונים"
          />

          {/* Batches */}
          <Input
            label="מספר אצוות *"
            type="number"
            value={productionForm.כמות_שיוצרה}
            onChange={e => setProductionForm(p => ({ ...p, כמות_שיוצרה: Math.max(1, Number(e.target.value)) }))}
            min={1}
            step={1}
          />

          {/* Live stock check — shown once recipe is selected */}
          {selectedRecipe && ingredientChecks.length > 0 && (
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: '#E7D2A6' }}>
              <div className="px-3 py-2 flex items-center justify-between" style={{ backgroundColor: '#FAF7F0' }}>
                <span className="text-xs font-semibold" style={{ color: '#2B1A10' }}>
                  סיכום מרכיבים — {productionForm.כמות_שיוצרה} אצווה{productionForm.כמות_שיוצרה !== 1 ? 'ות' : ''}
                </span>
                <span className={`text-xs font-bold ${hasProblems ? 'text-red-600' : 'text-green-700'}`}>
                  {hasProblems ? '⚠ חסר מלאי' : '✓ מלאי מספיק'}
                </span>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr style={{ backgroundColor: '#F5ECD8' }}>
                    <th className="px-3 py-1.5 text-right font-medium" style={{ color: '#6B4A2D' }}>חומר גלם</th>
                    <th className="px-3 py-1.5 text-center font-medium" style={{ color: '#6B4A2D' }}>נדרש</th>
                    <th className="px-3 py-1.5 text-center font-medium" style={{ color: '#6B4A2D' }}>קיים</th>
                    <th className="px-3 py-1.5 text-center font-medium" style={{ color: '#6B4A2D' }}>יחידה</th>
                    <th className="px-3 py-1.5 text-center font-medium" style={{ color: '#6B4A2D' }}>סטטוס</th>
                  </tr>
                </thead>
                <tbody>
                  {ingredientChecks.map(c => (
                    <tr key={c.id} className="border-t" style={{ borderColor: '#E8DED2' }}>
                      <td className="px-3 py-2" style={{ color: '#2B1A10' }}>{c.name}</td>
                      <td className="px-3 py-2 text-center font-medium" style={{ color: '#2B1A10' }}>{c.required.toFixed(3)}</td>
                      <td className="px-3 py-2 text-center" style={{ color: c.ok ? '#2D6648' : '#9D4B4A' }}>{c.available}</td>
                      <td className="px-3 py-2 text-center" style={{ color: '#6B4A2D' }}>
                        {c.unitMismatch
                          ? <span className="text-orange-600">{c.unit} ≠ {c.stockUnit}</span>
                          : c.unit}
                      </td>
                      <td className="px-3 py-2 text-center">
                        {c.unitMismatch ? (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold"
                            style={{ backgroundColor: '#FEF3C7', color: '#92400E' }}>יחידות שונות</span>
                        ) : c.ok ? (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold"
                            style={{ backgroundColor: '#E4EEE8', color: '#2A7A4F' }}>✓</span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold"
                            style={{ backgroundColor: '#FEE2E2', color: '#A0362C' }}>חסר {(c.required - c.available).toFixed(3)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Insufficiency warnings */}
              {hasProblems && (
                <div className="px-3 py-2 space-y-1" style={{ backgroundColor: '#FEE2E2' }}>
                  {ingredientChecks.filter(c => !c.ok).map(c => (
                    <p key={c.id} className="text-xs font-medium" style={{ color: '#A0362C' }}>
                      {c.unitMismatch
                        ? `⚠ ${c.name}: יחידות לא תואמות — מתכון: ${c.unit}, מלאי: ${c.stockUnit}`
                        : `⚠ אין מספיק מלאי עבור: ${c.name}. נדרש ${c.required.toFixed(3)} ${c.unit}, קיים ${c.available} ${c.stockUnit}`}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}

          {selectedRecipe && ingredientChecks.length === 0 && (
            <div className="rounded-lg border px-3 py-2 text-xs text-center" style={{ borderColor: '#E7D2A6', color: '#6B4A2D' }}>
              אין רכיבים מוגדרים במתכון זה
            </div>
          )}

          {/* Date + notes */}
          <div className="grid grid-cols-2 gap-4">
            <Input label="תאריך ייצור" type="date" value={productionForm.תאריך_ייצור}
              onChange={e => setProductionForm(p => ({ ...p, תאריך_ייצור: e.target.value }))} />
            <Textarea label="הערות" value={productionForm.הערות}
              onChange={e => setProductionForm(p => ({ ...p, הערות: e.target.value }))} rows={2} />
          </div>

          {/* Actions */}
          <div className="flex gap-3 justify-end pt-2">
            <Button variant="outline" onClick={() => setShowProductionModal(false)}>ביטול</Button>
            <Button
              onClick={handleProduction}
              loading={saving}
              disabled={!canProduce}
              title={!canProduce && hasProblems ? 'יש לתקן את המלאי לפני הייצור' : undefined}
            >
              אישור ייצור
            </Button>
          </div>
        </div>
      </Modal>

      {/* ── Auto-link preview modal ───────────────────────────────────────
          Three sections per spec: ready-to-link (checkboxes, default
          checked), needs-manual-review (with candidate lists), and
          no-match. Confirm sends only the checked safe pairs to
          /api/recipes/auto-link-apply, which re-validates server-side
          before writing מתכונים.מוצר_id. */}
      <Modal open={autoLinkOpen} onClose={() => setAutoLinkOpen(false)} title="שיוך מתכונים למוצרים אוטומטית" size="lg">
        <div className="space-y-4" dir="rtl">
          {autoLinkLoading && (
            <p className="text-sm py-6 text-center" style={{ color: '#8A7664' }}>טוען הצעות שיוך…</p>
          )}

          {!autoLinkLoading && autoLinkPreview && (
            <>
              <p className="text-[11.5px] px-3 py-2 rounded-lg" style={{ backgroundColor: '#FBF0E4', color: '#8B5E34', border: '1px solid #EDCF98' }}>
                אופציונלי — מתאים רק כששמות המתכונים והמוצרים זהים וברורים. השיוך הרגיל הוא ידני, ישירות מכרטיס המתכון.
              </p>
              <div className="text-[11.5px] flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 rounded-lg" style={{ backgroundColor: '#FAF7F0', color: '#6B4A2D' }}>
                <span>מתכונים ללא שיוך: <strong>{autoLinkPreview.totals.unlinkedRecipes}</strong></span>
                <span>מוצרים פעילים: <strong>{autoLinkPreview.totals.activeProducts}</strong></span>
                <span style={{ color: '#33623A' }}>מוכן לשיוך: <strong>{autoLinkPreview.totals.safe}</strong></span>
                <span style={{ color: '#8B5E34' }}>צריך בדיקה ידנית: <strong>{autoLinkPreview.totals.review}</strong></span>
                <span style={{ color: '#7A2E2E' }}>לא נמצא מוצר: <strong>{autoLinkPreview.totals.unmatched}</strong></span>
              </div>

              {/* Ready to link */}
              <section>
                <h4 className="text-sm font-bold mb-2" style={{ color: '#33623A' }}>מוכן לשיוך</h4>
                {autoLinkPreview.safe.length === 0 ? (
                  <p className="text-xs px-2 py-3 rounded-lg" style={{ backgroundColor: '#F8F6F2', color: '#8A7664' }}>אין מתכונים שמוכנים לשיוך אוטומטי.</p>
                ) : (
                  <div className="border rounded-lg overflow-hidden" style={{ borderColor: '#E8DED2' }}>
                    <table className="w-full text-xs">
                      <thead style={{ backgroundColor: '#EAF0E7' }}>
                        <tr>
                          <th className="px-2 py-2 w-8"></th>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>שם מתכון</th>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>מוצר מוצע</th>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>סוג התאמה</th>
                        </tr>
                      </thead>
                      <tbody>
                        {autoLinkPreview.safe.map(row => (
                          <tr key={row.recipeId} className="border-t" style={{ borderColor: '#E8DED2' }}>
                            <td className="px-2 py-2">
                              <input
                                type="checkbox"
                                checked={autoLinkChecked.has(row.recipeId)}
                                onChange={() => toggleAutoLinkRow(row.recipeId)}
                              />
                            </td>
                            <td className="px-2 py-2" style={{ color: '#2B1A10' }}>{row.recipeName}</td>
                            <td className="px-2 py-2" style={{ color: '#2B1A10' }}>{row.productName}</td>
                            <td className="px-2 py-2" style={{ color: '#8A7664' }}>
                              {row.matchType === 'exact' ? 'התאמה מדויקת' : 'התאמה לפי הכלה'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Needs manual review */}
              {autoLinkPreview.review.length > 0 && (
                <section>
                  <h4 className="text-sm font-bold mb-2" style={{ color: '#8B5E34' }}>צריך בדיקה ידנית</h4>
                  <div className="border rounded-lg overflow-hidden" style={{ borderColor: '#EDCF98' }}>
                    <table className="w-full text-xs">
                      <thead style={{ backgroundColor: '#FBF0E4' }}>
                        <tr>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>שם מתכון</th>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>מועמדים</th>
                        </tr>
                      </thead>
                      <tbody>
                        {autoLinkPreview.review.map(row => (
                          <tr key={row.recipeId} className="border-t" style={{ borderColor: '#EDCF98' }}>
                            <td className="px-2 py-2" style={{ color: '#2B1A10' }}>{row.recipeName}</td>
                            <td className="px-2 py-2" style={{ color: '#2B1A10' }}>
                              {row.candidates.map(c => `${c.productName} (${c.matchType === 'exact' ? 'מדויקת' : 'הכלה'})`).join(' · ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* No match found */}
              {autoLinkPreview.unmatched.length > 0 && (
                <section>
                  <h4 className="text-sm font-bold mb-2" style={{ color: '#7A2E2E' }}>לא נמצא מוצר מתאים</h4>
                  <div className="border rounded-lg overflow-hidden" style={{ borderColor: '#D8BCB6' }}>
                    <table className="w-full text-xs">
                      <thead style={{ backgroundColor: '#F0EAE8' }}>
                        <tr>
                          <th className="px-2 py-2 text-right font-bold" style={{ color: '#2B1A10' }}>שם מתכון</th>
                        </tr>
                      </thead>
                      <tbody>
                        {autoLinkPreview.unmatched.map(row => (
                          <tr key={row.recipeId} className="border-t" style={{ borderColor: '#D8BCB6' }}>
                            <td className="px-2 py-2" style={{ color: '#2B1A10' }}>{row.recipeName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] mt-1.5" style={{ color: '#8A7664' }}>
                    יש לפתוח כל מתכון ולשייך אותו ידנית למוצר למכירה דרך טופס המתכון.
                  </p>
                </section>
              )}

              <div className="flex gap-3 justify-end pt-2 border-t" style={{ borderColor: '#E8DED2' }}>
                <Button variant="outline" onClick={() => setAutoLinkOpen(false)} disabled={autoLinkApplying}>בטלי</Button>
                <Button
                  onClick={applyAutoLink}
                  disabled={autoLinkApplying || autoLinkPreview.safe.length === 0 || autoLinkChecked.size === 0}
                >
                  {autoLinkApplying ? 'משייכת…' : `אשרי שיוך אוטומטי (${autoLinkChecked.size})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* ── Manual per-recipe link picker ──────────────────────────────────
          Asks the operator first for the target TYPE (sale product / petit
          four), then renders the matching dropdown. PATCHes the recipe's
          production_target_type + production_target_id via
          /api/recipes/[id]; server re-validates the row is active. */}
      <Modal open={!!linkRecipeId} onClose={() => setLinkRecipeId(null)} title="שיוך מתכון למלאי מוגמר" size="md">
        <div className="space-y-4" dir="rtl">
          {linkRecipe && (
            <p className="text-[12px]" style={{ color: '#6B4A2D' }}>
              מתכון: <strong style={{ color: '#2B1A10' }}>{linkRecipe.שם_מתכון}</strong>
            </p>
          )}

          {/* Target-type selector — two big radio-style buttons */}
          <div>
            <p className="text-[12px] font-bold mb-2" style={{ color: '#2B1A10' }}>
              לאיזה מלאי המתכון הזה מוסיף כמות?
            </p>
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: 'sale_product' as const, label: 'מוצר למכירה' },
                { value: 'petit_four'  as const, label: 'סוג פטיפור' },
              ].map(opt => {
                const active = linkTargetType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => { setLinkTargetType(opt.value); setLinkSelectedTargetId(''); }}
                    className="text-[13px] font-medium h-10 rounded-lg transition-colors border"
                    style={{
                      backgroundColor: active ? '#7A4820' : '#FFFFFF',
                      color:           active ? '#FFFFFF' : '#2B1A10',
                      borderColor:     active ? '#7A4820' : '#E8DED2',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Matching picker — sale-product or petit-four based on type */}
          {linkTargetType === 'sale_product' ? (
            <div>
              <Combobox
                label="בחרי את המוצר למכירה"
                value={linkSelectedTargetId}
                onChange={setLinkSelectedTargetId}
                options={products.map(p => ({ value: p.id, label: p.שם_מוצר, searchText: productSearchText(p.שם_מוצר, p.sku), hint: p.sku || undefined }))}
                placeholder="בחירת מוצר…"
                searchPlaceholder="חיפוש מוצר..."
                emptyText="לא נמצאו מוצרים"
              />
              <p className="text-[11.5px] mt-1.5" style={{ color: '#8A7664' }}>
                כשנרשום ייצור למתכון הזה, המערכת תוסיף מלאי למוצר שבחרת כאן.
              </p>
            </div>
          ) : (
            <div>
              <Combobox
                label="בחרי את סוג הפטיפור"
                value={linkSelectedTargetId}
                onChange={setLinkSelectedTargetId}
                options={petitFourTypes.map(p => ({ value: p.id, label: p.שם_פטיפור }))}
                placeholder="בחירת סוג פטיפור…"
                searchPlaceholder="חיפוש סוג פטיפור..."
                emptyText="לא נמצאו סוגי פטיפורים פעילים"
              />
              <p className="text-[11.5px] mt-1.5" style={{ color: '#8A7664' }}>
                כשנרשום ייצור למתכון הזה, המערכת תוסיף מלאי לסוג הפטיפור שבחרת כאן.
              </p>
            </div>
          )}

          <div className="flex gap-3 justify-end pt-2 border-t" style={{ borderColor: '#E8DED2' }}>
            <Button variant="outline" onClick={() => setLinkRecipeId(null)} disabled={linkSaving}>ביטול</Button>
            <Button onClick={saveLink} disabled={linkSaving || !linkSelectedTargetId}>
              {linkSaving ? 'שומרת…' : 'שמירה'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
