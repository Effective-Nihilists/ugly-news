import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { MarkOp } from '../../../shared/reader/marks';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import { READER_PICTURE_BUCKET } from '../../../server/reader/pictureBucket';
import {
  COMPACT_OPS_PER_ROW,
  pruneReader,
} from '../../../server/reader/retention';

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

const NOW = Date.UTC(2026, 11, 14, 12);
const DAY = 24 * 3_600_000;
const OLD = NOW - 31 * DAY;
const FRESH = NOW - 2 * DAY;

let db: ReaderDb;
let exec: SqliteExec;
let failNext: Error[];
let deletes: { bucket: string; key: string }[];
let failKeys: Set<string>;

let files: Set<string>;
let listed: string[];
let pageSize = 1000;
let hasList = true;

const storage = {
  delete: (bucket: string, key: string): Promise<void> => {
    if (failKeys.has(key)) return Promise.reject(new Error('r2 down'));
    deletes.push({ bucket, key });
    files.delete(key);
    return Promise.resolve();
  },
  list: (
    _bucket: string,
    prefix: string,
    cursor?: string,
  ): Promise<{ keys: string[]; cursor: string | null }> => {
    listed.push(prefix);
    const all = [...files].filter((k) => k.startsWith(prefix)).sort();
    const rest = cursor === undefined ? all : all.filter((k) => k > cursor);
    const keys = rest.slice(0, pageSize);
    return Promise.resolve({
      keys,
      cursor: rest.length > pageSize ? (keys.at(-1) ?? null) : null,
    });
  },
};

const dayKey = (daysAgo: number, id: string) =>
  `reader/img/${new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)}/${id}.webp`;

function save(storyId: string) {
  return db.setDoc(collections.readerSaved, {
    _id: `u1_${storyId}`,
    userId: 'u1',
    storyId,
    savedAt: NOW,
    ...dbDefaults(),
  });
}

function story(
  id: string,
  publishedAt: number,
  imageKey: string | null = null,
) {
  const s: ReaderStory = {
    _id: id,
    siteId: 'xkcd',
    guidHash: `g${id}`,
    urlHash: `u${id}`,
    url: `https://x.example/${id}`,
    title: id,
    author: null,
    publishedAt,
    firstSeenAt: publishedAt,
    feedHtml: '<p>x</p>',
    feedFullText: false,
    imageSrc: null,
    imageKey,
    imageW: null,
    imageH: null,
    imageState: imageKey ? 'ready' : 'none',
    articleHtml: null,
    articleState: 'todo',
    prepareAt: null,
    ...dbDefaults(),
  };
  return db.setDoc(collections.readerStory, s);
}

async function storyIds(): Promise<string[]> {
  const rows = await db.getDocs(collections.readerStory, {}, { limit: 1000 });
  return rows.map((r) => r._id).sort();
}

function batch(userId: string, id: string, ops: MarkOp[]) {
  return db.setDoc(collections.readerMarkBatch, {
    _id: id,
    userId,
    ops,
    at: NOW,
    ...dbDefaults(),
  });
}

const run = (
  o: {
    batchSize?: number;
    maxBatches?: number;
    deadlineMs?: number;
    clock?: () => number;
  } = {},
) =>
  pruneReader({
    exec,
    db,
    storage: hasList ? storage : { delete: storage.delete },
    now: NOW,
    ...o,
  });

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  failNext = [];
  deletes = [];
  failKeys = new Set();
  files = new Set();
  listed = [];
  pageSize = 1000;
  hasList = true;
  exec = {
    all: <T>(q: string, params: readonly unknown[] = []) => {
      const e = failNext.shift();
      if (e) return Promise.reject(e);
      return Promise.resolve(file.prepare(q).all(...params) as T[]);
    },
    run: (q: string, params: readonly unknown[] = []) => {
      file.prepare(q).run(...params);
      return Promise.resolve();
    },
  };
  createAdapter().sqlite = exec;
  db = createTypedDB(collections);
});

describe('pruneReader', () => {
  it('deletes old story rows without touching their pictures', async () => {
    await story('old1', OLD, dayKey(0, 'old1'));
    await story('old2', OLD);
    await story('new1', FRESH, dayKey(2, 'new1'));
    files.add(dayKey(0, 'old1'));
    const r = await run();
    expect(r).toEqual({ done: true });
    expect(await storyIds()).toEqual(['new1']);
    expect(deletes).toEqual([]);
  });

  it('stops between batches once the deadline has passed', async () => {
    for (let i = 0; i < 5; i++) await story(`s${i}`, OLD);
    const r = await run({ batchSize: 2, deadlineMs: 0, clock: () => 1 });
    expect(r).toEqual({ done: false });
    expect(await storyIds()).toHaveLength(3);
  });

  it('runs on an empty database', async () => {
    expect(await run()).toEqual({ done: true });
  });

  it('keeps saved stories and their pictures', async () => {
    await story('kept', OLD, dayKey(40, 'kept'));
    await story('gone', OLD, dayKey(40, 'gone'));
    await save('kept');
    files.add(dayKey(40, 'kept')).add(dayKey(40, 'gone'));
    await run();
    expect(await storyIds()).toEqual(['kept']);
    expect(deletes.map((d) => d.key)).toEqual([dayKey(40, 'gone')]);
  });

  it('empties a 32-day folder except a saved story, and leaves a 29-day folder', async () => {
    await save('kept');
    for (const k of [
      dayKey(32, 'kept'),
      dayKey(32, 'a'),
      dayKey(32, 'b'),
      dayKey(29, 'c'),
      dayKey(31, 'd'),
    ])
      files.add(k);
    expect(await run()).toEqual({ done: true });
    expect([...files].sort()).toEqual(
      [dayKey(32, 'kept'), dayKey(29, 'c'), dayKey(31, 'd')].sort(),
    );
    expect(deletes.every((d) => d.bucket === READER_PICTURE_BUCKET)).toBe(true);
  });

  it('removes a picture whose story row is already gone, across pages', async () => {
    pageSize = 2;
    for (let i = 0; i < 5; i++) files.add(dayKey(45, `ghost${i}`));
    expect(await run()).toEqual({ done: true });
    expect(files.size).toBe(0);
  });

  it('only lists and deletes under the reader prefix', async () => {
    files.add('avatars/x.webp').add(dayKey(60, 'a'));
    await run();
    expect(files.has('avatars/x.webp')).toBe(true);
    expect(listed.every((p) => p.startsWith('reader/img/'))).toBe(true);
  });

  it('deletes every key in an old folder except saved pictures', async () => {
    await save('kept');
    const odd = [
      `reader/img/${dayKey(40, 'x').split('/')[2]}/note.png`,
      `reader/img/${dayKey(40, 'x').split('/')[2]}/sub/deep.webp`,
    ];
    for (const k of [...odd, dayKey(40, 'kept'), dayKey(40, 'x')]) files.add(k);
    expect(await run()).toEqual({ done: true });
    expect([...files]).toEqual([dayKey(40, 'kept')]);
  });

  it('ignores undated keys and non-date folders', async () => {
    for (const k of [
      'reader/img/xkcd_1.webp',
      'reader/img/notes/a.webp',
      'reader/img/2020-1-1/a.webp',
    ])
      files.add(k);
    expect(await run()).toEqual({ done: true });
    expect(files.size).toBe(3);
  });

  it('checks the deadline before the first list call', async () => {
    files.add(dayKey(45, 'a'));
    expect(await run({ deadlineMs: 0, clock: () => 1 })).toEqual({
      done: false,
    });
    expect(listed).toEqual([]);
    expect(files.size).toBe(1);
  });

  it('stops between delete chunks of one big page when the deadline passes', async () => {
    for (let i = 0; i < 450; i++) files.add(dayKey(45, `g${i}`));
    let calls = 0;
    // Passes the pre-list check, then expires after the first chunk.
    const r = await run({ deadlineMs: 1, clock: () => calls++ });
    expect(r).toEqual({ done: false });
    expect(files.size).toBe(250);
    expect(await run()).toEqual({ done: true });
    expect(files.size).toBe(0);
  });

  it('compacts mark batches even when the picture phase is cut short', async () => {
    await story('live', FRESH);
    await batch('u1', 'b1', [{ s: 'live', r: true, at: NOW - DAY }]);
    await batch('u1', 'b2', [{ s: 'live', r: false, at: NOW - DAY + 1 }]);
    for (let i = 0; i < 5; i++) files.add(dayKey(45, `g${i}`));
    let calls = 0;
    pageSize = 1;
    const r = await run({ deadlineMs: 1, clock: () => calls++ });
    const rows = await db.getDocs(
      collections.readerMarkBatch,
      { userId: 'u1' },
      { limit: 10 },
    );
    expect(rows).toHaveLength(1);
    expect(r.done).toBe(false);
  });

  it('keeps going when one picture cannot be deleted', async () => {
    files.add(dayKey(40, 'a')).add(dayKey(40, 'b'));
    failKeys.add(dayKey(40, 'a'));
    expect(await run()).toEqual({ done: true });
    expect([...files]).toEqual([dayKey(40, 'a')]);
  });

  it('skips the picture phase when storage cannot list', async () => {
    hasList = false;
    files.add(dayKey(40, 'a'));
    expect(await run()).toEqual({ done: true });
    expect(files.size).toBe(1);
  });

  it('reports done: false when the deadline cuts the picture phase short', async () => {
    pageSize = 1;
    for (let i = 0; i < 6; i++) files.add(dayKey(45, `g${i}`));
    let t = 0;
    const r = await run({ deadlineMs: 3, clock: () => t++ });
    expect(r).toEqual({ done: false });
    expect(files.size).toBeGreaterThan(0);
    expect(await run()).toEqual({ done: true });
    expect(files.size).toBe(0);
  });

  it('stops after maxBatches and reports done: false', async () => {
    for (let i = 0; i < 5; i++) await story(`s${i}`, OLD);
    expect(await run({ batchSize: 2, maxBatches: 2 })).toEqual({ done: false });
    expect(await storyIds()).toHaveLength(1);
    expect(await run({ batchSize: 2, maxBatches: 2 })).toEqual({ done: true });
    expect(await storyIds()).toEqual([]);
  });

  it('retries a transient D1 error', async () => {
    await story('old', OLD);
    failNext.push(
      new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.'),
    );
    expect(await run()).toEqual({ done: true });
    expect(await storyIds()).toEqual([]);
  });

  it("compacts a user's mark batches into one and drops ops for gone stories", async () => {
    await story('live', FRESH);
    await batch('u1', 'b1', [
      { s: 'live', r: true, at: 10 + NOW - DAY },
      { s: 'ghost', r: true, at: NOW - DAY },
    ]);
    await batch('u1', 'b2', [{ s: 'live', r: false, at: 20 + NOW - DAY }]);
    await batch('u2', 'b3', [{ s: 'live', r: true, at: NOW - DAY }]);
    expect(await run()).toEqual({ done: true });
    const u1 = await db.getDocs(
      collections.readerMarkBatch,
      { userId: 'u1' },
      { limit: 10 },
    );
    expect(u1).toHaveLength(1);
    expect(u1[0]!.ops).toEqual([{ s: 'live', r: false, at: 20 + NOW - DAY }]);
    const u2 = await db.getDocs(
      collections.readerMarkBatch,
      { userId: 'u2' },
      { limit: 10 },
    );
    expect(u2.map((b) => b._id)).toEqual(['b3']);
  });

  it('writes a large merged state in rows of at most COMPACT_OPS_PER_ROW ops', async () => {
    const n = COMPACT_OPS_PER_ROW + 1_500;
    for (let i = 0; i < n; i++) await story(`s${i}`, FRESH);
    const ops = (from: number, to: number, r: boolean): MarkOp[] =>
      Array.from({ length: to - from }, (_, k) => ({
        s: `s${from + k}`,
        r,
        at: NOW - DAY + k,
      }));
    await batch('u1', 'b1', ops(0, 3_500, true));
    await batch('u1', 'b2', ops(3_500, n, true));
    await batch('u1', 'b3', [{ s: 's0', r: false, at: NOW }]);
    expect(await run()).toEqual({ done: true });
    const rowsAfter = await db.getDocs(
      collections.readerMarkBatch,
      { userId: 'u1' },
      { limit: 10 },
    );
    expect(rowsAfter.map((b) => b.ops.length).sort((x, y) => x - y)).toEqual([
      1_500,
      COMPACT_OPS_PER_ROW,
    ]);
    const all = rowsAfter.flatMap((b) => b.ops);
    expect(new Set(all.map((o) => o.s)).size).toBe(n);
    expect(all.find((o) => o.s === 's0')).toEqual({
      s: 's0',
      r: false,
      at: NOW,
    });
  });

  it('reads a bounded number of ops per user per pass and finishes later', async () => {
    for (let i = 0; i < 1_000; i++) await story(`s${i}`, FRESH);
    for (let b = 0; b < 100; b++)
      await batch(
        'u1',
        `b${String(b).padStart(3, '0')}`,
        Array.from({ length: 1_000 }, (_, k) => ({
          s: `s${k}`,
          r: b % 2 === 0,
          at: NOW - DAY + b,
        })),
      );
    expect(await run()).toEqual({ done: true });
    // 60 rows (60,000 ops) folded into one; 40 wait for the next pass.
    const count = async () =>
      (
        await db.getDocs(
          collections.readerMarkBatch,
          { userId: 'u1' },
          { limit: 200 },
        )
      ).length;
    expect(await count()).toBe(41);
    await run();
    expect(await count()).toBe(1);
    const [only] = await db.getDocs(
      collections.readerMarkBatch,
      { userId: 'u1' },
      { limit: 1 },
    );
    // Batch 99 (odd, so unread) has the latest stamp for every story.
    expect(only!.ops.every((o) => !o.r && o.at === NOW - DAY + 99)).toBe(true);
  });

  it("one user's failed compaction does not stop the others or the clean-up", async () => {
    await story('live', FRESH);
    await story('old', OLD);
    files.add(dayKey(40, 'old'));
    await batch('u1', 'b1', [{ s: 'live', r: true, at: NOW - DAY }]);
    await batch('u1', 'b2', [{ s: 'live', r: false, at: NOW - DAY + 1 }]);
    await batch('u2', 'b3', [{ s: 'live', r: true, at: NOW - DAY }]);
    await batch('u2', 'b4', [{ s: 'live', r: true, at: NOW - DAY + 1 }]);
    const brokenForU1 = new Proxy(db, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (prop !== 'setDoc' || typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const doc = args[1] as { userId?: string };
          if (doc.userId === 'u1')
            return Promise.reject(new Error('D1_ERROR: SQLITE_TOOBIG'));
          return Reflect.apply(value, target, args) as unknown;
        };
      },
    });
    const errors: string[] = [];
    const spy = vi
      .spyOn(console, 'error')
      .mockImplementation((m: unknown) => errors.push(String(m)));
    const r = await pruneReader({
      exec,
      db: brokenForU1,
      storage,
      now: NOW,
    });
    spy.mockRestore();
    expect(r).toEqual({ done: true });
    expect(errors.join('\n')).toContain('compacting marks for u1 failed');
    const ids = async (userId: string) =>
      (await db.getDocs(collections.readerMarkBatch, { userId }, { limit: 10 }))
        .map((b) => b._id)
        .sort();
    expect(await ids('u1')).toEqual(['b1', 'b2']);
    expect(await ids('u2')).toHaveLength(1);
    expect(await storyIds()).toEqual(['live']);
    // The picture phase after the compaction still ran.
    expect(files.has(dayKey(40, 'old'))).toBe(false);
  });
});
