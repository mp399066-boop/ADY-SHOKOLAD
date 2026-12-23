import { describe, expect, it } from 'vitest';
import { checkRows, type DedupeRow } from '@/lib/finance-import-dedupe';

const row = (over: Partial<DedupeRow> = {}): DedupeRow => ({ תאריך: '2026-12-01', סכום: 100, שם_ספק: 'ספק א', מספר_מסמך: null, תיאור: null, ...over });
const st = (rows: DedupeRow[], saved: DedupeRow[] = []) => checkRows(rows, saved).map(c => c.status);

describe('checkRows', () => {
  it('different rows are new', () => expect(st([row(), row({ סכום: 101 }), row({ מספר_מסמך: '7' })])).toEqual(['new', 'new', 'new']));
  it('a credit is not a duplicate of the expense', () => expect(st([row(), row({ סכום: -100 })])).toEqual(['new', 'new']));
  it('ignores spaces in names and numeric strings from the DB', () =>
    expect(st([row({ שם_ספק: ' ספק  א ' })], [row({ סכום: '100.00' })])).toEqual(['exists']));
  it('a repeat inside the file points at the first row', () =>
    expect(checkRows([row(), row({ סכום: 5 }), row()], [])[2]).toEqual({ status: 'repeat', of: 0 }));
  it('one saved expense covers only one of two identical rows', () => expect(st([row(), row()], [row()])).toEqual(['exists', 'repeat']));
  it('re-importing after both were saved adds nothing', () => expect(st([row(), row()], [row(), row()])).toEqual(['exists', 'exists']));
  it('matches by description first, so the missing row is the one flagged', () => {
    const r = checkRows([row({ תיאור: 'חלב' }), row({ תיאור: 'קמח' })], [row({ תיאור: 'קמח' })]);
    expect(r[0]).toEqual({ status: 'repeat', of: 1 });
    expect(r[1].status).toBe('exists');
  });
});
