import { describe, expect, it } from 'vitest';
import type { ReaderDb } from '../../../server/reader/db';
import {
  compactMarks,
  readerMark,
  readerSave,
  readerSavedIds,
  readIdsFor,
  usersWithManyBatches,
} from '../../../server/reader/marks';
import { mergeMarks } from '../../../shared/reader/marks';

const NOW = Date.UTC(2026, 11, 14, 12);
const DAY = 24 * 3_600_000;
type Row = Record<string, unknown> & { _id: string };

function memDb() {
  const tables = new Map<string, Map<string, Row>>();
  const table = (c: { name: string }) => {
    let t = tables.get(c.name);
    if (!t) tables.set(c.name, (t = new Map()));
    return t;
  };
  const writes: string[] = [];
  const db = {
    getDoc: async (c: { name: string }, id: string) => table(c).get(id) ?? null,
    getDocs: async (
      c: { name: string },
      f: Record<string, unknown>,
      o?: { limit?: number; skip?: number },
    ) =>
      [...table(c).values()]
        .filter((r) => Object.entries(f).every(([k, v]) => r[k] === v))
        .slice(o?.skip ?? 0)
        .slice(0, o?.limit ?? 1e9),
    setDoc: async (c: { name: string }, doc: Row) => {
      writes.push(c.name);
      table(c).set(doc._id, doc);
      return true;
    },
    deleteDoc: async (c: { name: string }, id: string) => {
      table(c).delete(id);
    },
  };
  return {
    db: db as unknown as ReaderDb,
    table: (name: string) => table({ name }),
    writes,
  };
}

describe('mergeMarks', () => {
  it('two devices marking different stories at once both count', () => {
    const m = mergeMarks([
      { ops: [{ s: 'a', r: true, at: 1 }] },
      { ops: [{ s: 'b', r: true, at: 1 }] },
    ]);
    expect([...m.keys()].sort()).toEqual(['a', 'b']);
  });

  it('a later unread beats an earlier read and vice versa', () => {
    const a = mergeMarks([
      { ops: [{ s: 'a', r: true, at: 1 }] },
      { ops: [{ s: 'a', r: false, at: 2 }] },
    ]);
    expect(a.get('a')?.read).toBe(false);
    const b = mergeMarks([
      { ops: [{ s: 'a', r: false, at: 1 }] },
      { ops: [{ s: 'a', r: true, at: 2 }] },
    ]);
    expect(b.get('a')?.read).toBe(true);
  });

  it('a tie goes to read', () => {
    const m = mergeMarks([
      { ops: [{ s: 'a', r: false, at: 5 }] },
      { ops: [{ s: 'a', r: true, at: 5 }] },
    ]);
    expect(m.get('a')?.read).toBe(true);
  });
});

describe('readerMark', () => {
  it('one mark call writes one row however many ops it carries', async () => {
    const m = memDb();
    const ops = Array.from({ length: 300 }, (_, i) => ({
      s: `s${i}`,
      r: true,
      at: NOW,
    }));
    await readerMark(m.db, 'u1', ops, NOW);
    expect(m.writes).toEqual(['readerMarkBatch']);
    expect((await readIdsFor(m.db, 'u1', NOW)).size).toBe(300);
  });

  it('clamps a stamp more than 5 minutes ahead to now', async () => {
    const m = memDb();
    await readerMark(
      m.db,
      'u1',
      [
        { s: 'far', r: true, at: NOW + DAY },
        { s: 'near', r: true, at: NOW + 60_000 },
      ],
      NOW,
    );
    const ops = [...m.table('readerMarkBatch').values()][0]!.ops as {
      s: string;
      at: number;
    }[];
    expect(ops.find((o) => o.s === 'far')?.at).toBe(NOW);
    expect(ops.find((o) => o.s === 'near')?.at).toBe(NOW + 60_000);
  });

  it('only returns the asking user, and ignores ops older than 30 days', async () => {
    const m = memDb();
    await readerMark(m.db, 'u1', [{ s: 'a', r: true, at: NOW }], NOW);
    await readerMark(
      m.db,
      'u1',
      [{ s: 'old', r: true, at: NOW - 31 * DAY }],
      NOW,
    );
    await readerMark(m.db, 'u2', [{ s: 'x', r: true, at: NOW }], NOW);
    expect([...(await readIdsFor(m.db, 'u1', NOW))]).toEqual(['a']);
  });

  it('a later unread removes the id from the read set', async () => {
    const m = memDb();
    await readerMark(m.db, 'u1', [{ s: 'a', r: true, at: NOW - 10 }], NOW);
    await readerMark(m.db, 'u1', [{ s: 'a', r: false, at: NOW }], NOW);
    expect((await readIdsFor(m.db, 'u1', NOW)).size).toBe(0);
  });
});

describe('compactMarks', () => {
  it('keeps the merged result and drops ops older than 30 days', async () => {
    const m = memDb();
    await readerMark(m.db, 'u1', [{ s: 'a', r: true, at: NOW - 100 }], NOW);
    await readerMark(m.db, 'u1', [{ s: 'a', r: false, at: NOW - 50 }], NOW);
    await readerMark(
      m.db,
      'u1',
      [{ s: 'b', r: true, at: NOW - 40 * DAY }],
      NOW,
    );
    await readerMark(m.db, 'u1', [{ s: 'c', r: true, at: NOW - DAY }], NOW);
    await readerMark(m.db, 'u2', [{ s: 'z', r: true, at: NOW }], NOW);
    expect(await usersWithManyBatches(m.db)).toEqual(['u1']);
    await compactMarks(m.db, 'u1', NOW);
    const mine = [...m.table('readerMarkBatch').values()].filter(
      (r) => r.userId === 'u1',
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]!.ops as unknown[]).toHaveLength(2);
    expect([...(await readIdsFor(m.db, 'u1', NOW))]).toEqual(['c']);
    expect([...(await readIdsFor(m.db, 'u2', NOW))]).toEqual(['z']);
    expect(await usersWithManyBatches(m.db)).toEqual([]);
  });
});

describe('readerSave', () => {
  const story = (m: ReturnType<typeof memDb>) =>
    m.table('readerStory').set('st1', { _id: 'st1' });

  it('saving twice keeps one row; unsaving deletes it', async () => {
    const m = memDb();
    story(m);
    await readerSave(m.db, 'u1', 'st1', true, NOW);
    await readerSave(m.db, 'u1', 'st1', true, NOW + 1);
    expect([...m.table('readerSaved').keys()]).toEqual(['u1_st1']);
    expect([...(await readerSavedIds(m.db, 'u1'))]).toEqual(['st1']);
    expect(await readerSave(m.db, 'u1', 'st1', false, NOW)).toEqual({
      saved: false,
    });
    expect(m.table('readerSaved').size).toBe(0);
  });

  it('rejects saving a story that does not exist', async () => {
    const m = memDb();
    await expect(readerSave(m.db, 'u1', 'nope', true, NOW)).rejects.toThrow();
    expect(m.table('readerSaved').size).toBe(0);
  });
});
