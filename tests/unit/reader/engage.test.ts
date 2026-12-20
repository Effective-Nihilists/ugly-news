import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import { encodeVec, VEC_DIMS } from '../../../server/reader/cluster';
import {
  bumpDay,
  dayId,
  loadTaste,
  readerEngage,
  readerTasteReset,
} from '../../../server/reader/engage';

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

const NOW = Date.UTC(2026, 11, 20, 12);
const USER = 'user-1';
let db: ReaderDb;
let sql: SqliteExec;

function axis(i: number): Int8Array {
  const v = new Int8Array(VEC_DIMS);
  v[i] = 127;
  return v;
}

async function story(id: string, siteId: string, vec: Int8Array | null) {
  const s: ReaderStory = {
    _id: id,
    siteId,
    guidHash: `g-${id}`,
    urlHash: `u-${id}`,
    url: `https://${siteId}.example/${id}`,
    title: `Title ${id}`,
    author: null,
    publishedAt: NOW - 3_600_000,
    firstSeenAt: NOW - 3_600_000,
    feedHtml: '<p>text</p>',
    feedFullText: false,
    imageSrc: null,
    imageKey: null,
    imageW: null,
    imageH: null,
    imageState: 'none',
    prepareAt: null,
    clusterId: id,
    ...dbDefaults(),
  };
  await db.setDoc(collections.readerStory, s);
  if (vec)
    await db.setDoc(collections.readerStoryVec, {
      _id: id,
      siteId,
      publishedAt: s.publishedAt,
      clusterId: id,
      vec: encodeVec(vec),
      template: false,
      ...dbDefaults(),
    });
}

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  sql = {
    all: <T>(q: string, params: readonly unknown[] = []) =>
      Promise.resolve(file.prepare(q).all(...params) as T[]),
    run: (q: string, params: readonly unknown[] = []) => {
      file.prepare(q).run(...params);
      return Promise.resolve();
    },
  };
  createAdapter().sqlite = sql;
  db = createTypedDB(collections);
});

describe('readerEngage', () => {
  it('an open on a story with a vector makes an interest point', async () => {
    await story('a', 'the-verge', axis(0));
    await readerEngage(db, sql, USER, [{ s: 'a', k: 'open', at: NOW }], NOW);
    const t = await loadTaste(db, USER);
    expect(t.interests).toHaveLength(1);
    expect(t.interests[0]!.exampleTitle).toBe('Title a');
    expect(t.sites['the-verge']).toEqual({ shown: 0, engaged: 1 });
  });

  it('a story whose vector was pruned updates only the site stats', async () => {
    await story('old', 'xkcd', null);
    await readerEngage(db, sql, USER, [{ s: 'old', k: 'save', at: NOW }], NOW);
    const t = await loadTaste(db, USER);
    expect(t.interests).toHaveLength(0);
    expect(t.sites['xkcd']).toEqual({ shown: 0, engaged: 1 });
  });

  it('an unknown story id is ignored', async () => {
    await expect(
      readerEngage(db, sql, USER, [{ s: 'nope', k: 'open', at: NOW }], NOW),
    ).resolves.toEqual({ ok: true });
    expect((await loadTaste(db, USER)).positives).toBe(0);
  });

  it('the same story and kind twice in one call counts once', async () => {
    await story('a', 'the-verge', axis(0));
    await readerEngage(
      db,
      sql,
      USER,
      [
        { s: 'a', k: 'open', at: NOW },
        { s: 'a', k: 'open', at: NOW + 1 },
      ],
      NOW,
    );
    expect((await loadTaste(db, USER)).positives).toBe(1);
  });

  it('day counters add up across calls, by batch bucket', async () => {
    await story('a', 'the-verge', axis(0));
    await story('b', 'the-verge', axis(1));
    await readerEngage(
      db,
      sql,
      USER,
      [{ s: 'a', k: 'open', at: NOW, b: 1 }],
      NOW,
    );
    await readerEngage(
      db,
      sql,
      USER,
      [
        { s: 'b', k: 'open', at: NOW, b: 5 },
        { s: 'b', k: 'read', at: NOW },
      ],
      NOW,
    );
    await bumpDay(db, USER, NOW, { shown_b1: 30 });
    const day = await db.getDoc(collections.readerEngageDay, dayId(USER, NOW));
    expect(day?.counts).toEqual({
      open_b1: 1,
      open_b3: 1,
      read_b0: 1,
      shown_b1: 30,
    });
  });

  it('reset deletes what was learned', async () => {
    await story('a', 'the-verge', axis(0));
    await readerEngage(db, sql, USER, [{ s: 'a', k: 'open', at: NOW }], NOW);
    await readerTasteReset(db, USER);
    expect((await loadTaste(db, USER)).interests).toHaveLength(0);
    expect(await db.getDoc(collections.readerTaste, USER)).toBeNull();
  });
});
