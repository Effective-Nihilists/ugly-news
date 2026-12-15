import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { MarkOp } from '../../../shared/reader/marks';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import { READER_PICTURE_BUCKET } from '../../../server/reader/pictureBucket';
import { pruneReader } from '../../../server/reader/retention';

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

const storage = {
  delete: (bucket: string, key: string): Promise<void> => {
    if (failKeys.has(key)) return Promise.reject(new Error('r2 down'));
    deletes.push({ bucket, key });
    return Promise.resolve();
  },
};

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

const run = (o: { batchSize?: number; maxBatches?: number } = {}) =>
  pruneReader({ exec, db, storage, now: NOW, ...o });

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  failNext = [];
  deletes = [];
  failKeys = new Set();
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
  it('deletes stories and pictures older than 30 days', async () => {
    await story('old1', OLD, 'reader/img/old1.webp');
    await story('old2', OLD);
    await story('new1', FRESH, 'reader/img/new1.webp');
    const r = await run();
    expect(r).toEqual({ done: true });
    expect(await storyIds()).toEqual(['new1']);
    expect(deletes).toEqual([
      { bucket: READER_PICTURE_BUCKET, key: 'reader/img/old1.webp' },
    ]);
  });

  it('deletes the row but not a picture key outside the reader prefix', async () => {
    await story('x', OLD, 'avatars/someone.webp');
    expect(await run()).toEqual({ done: true });
    expect(await storyIds()).toEqual([]);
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
    await story('kept', OLD, 'reader/img/kept.webp');
    await story('gone', OLD, 'reader/img/gone.webp');
    await db.setDoc(collections.readerSaved, {
      _id: 'u1_kept',
      userId: 'u1',
      storyId: 'kept',
      savedAt: NOW,
      ...dbDefaults(),
    });
    await run();
    expect(await storyIds()).toEqual(['kept']);
    expect(deletes.map((d) => d.key)).toEqual(['reader/img/gone.webp']);
  });

  it('keeps the row when its picture cannot be deleted, and retries next run', async () => {
    await story('a', OLD, 'reader/img/a.webp');
    await story('b', OLD, 'reader/img/b.webp');
    failKeys.add('reader/img/a.webp');
    expect(await run({ batchSize: 1 })).toEqual({ done: true });
    expect(await storyIds()).toEqual(['a']);
    failKeys.clear();
    await run();
    expect(await storyIds()).toEqual([]);
    expect(deletes.map((d) => d.key)).toContain('reader/img/a.webp');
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
});
