// Duplicate detection for the expense import. Pure — the API route uses it both
// for the preview and for the import itself, so they always agree.
import { round2 } from '@/lib/finance';

export interface DedupeRow {
  תאריך: string;
  סכום: number | string;
  שם_ספק: string | null;
  מספר_מסמך: string | null;
  תיאור?: string | null;
}

const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export const dedupeKey = (r: DedupeRow) =>
  [r.תאריך, round2(Number(r.סכום)).toFixed(2), norm(r.שם_ספק), norm(r.מספר_מסמך)].join('|');

export type RowCheck<E> =
  | { status: 'new' }
  /** The same expense is already saved in the system. */
  | { status: 'exists'; existing: E }
  /** Same details as another row of the file (index), with no saved expense left to match it. */
  | { status: 'repeat'; of: number };

/**
 * Each saved expense is matched to at most one row: two identical rows against
 * one saved expense → one 'exists' and one 'repeat'. Rows with the same
 * description are matched first, so the right one of the two is flagged.
 */
export function checkRows<E extends DedupeRow>(rows: DedupeRow[], saved: E[]): RowCheck<E>[] {
  const pool = new Map<string, E[]>();
  for (const e of saved) {
    const k = dedupeKey(e);
    const list = pool.get(k);
    if (list) list.push(e); else pool.set(k, [e]);
  }
  const keys = rows.map(dedupeKey);
  const out: (RowCheck<E> | undefined)[] = new Array(rows.length).fill(undefined);

  rows.forEach((r, i) => {
    const list = pool.get(keys[i]);
    const at = list ? list.findIndex(e => norm(e.תיאור) === norm(r.תיאור)) : -1;
    if (at >= 0) out[i] = { status: 'exists', existing: list!.splice(at, 1)[0] };
  });
  const firstOfKey = new Map<string, number>();
  rows.forEach((_, i) => {
    if (!out[i]) {
      const next = pool.get(keys[i])?.shift();
      if (next) out[i] = { status: 'exists', existing: next };
    }
    if (out[i] && !firstOfKey.has(keys[i])) firstOfKey.set(keys[i], i);
  });
  return rows.map((_, i) => {
    if (out[i]) return out[i]!;
    const first = firstOfKey.get(keys[i]);
    if (first != null) return { status: 'repeat', of: first };
    firstOfKey.set(keys[i], i);
    return { status: 'new' };
  });
}
