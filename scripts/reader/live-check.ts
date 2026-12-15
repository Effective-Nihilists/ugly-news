/**
 * The live done check: import the six sites the owner named into a fresh
 * local SQLite file standing in for D1 (as ingest-local does), with the real
 * network fetcher, and assert that
 *   - each site has a story from the last 7 days (xkcd: 14, as it posts
 *     three times a week and a slow week can leave 7 days empty), and
 *   - every xkcd story has a converted picture (a WebP of ours, fallback
 *     codec) at the comic's original width.
 * Pictures go to `local/pictures/` so they can be opened and checked by eye.
 * Exits 1 on any failure.
 *
 * Run: pnpm run reader:live-check
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import { wasmCodec } from '../../server/reader/codec-wasm';
import { imageSize } from '../../server/reader/imageSize';
import { ingestFeed } from '../../server/reader/ingest';
import {
  PICTURE_MAX_WIDTH,
  prepareStory,
  readerPrepare,
} from '../../server/reader/prepare';
import { safeFetch } from '../../server/reader/safeFetch';

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

const DAY_MS = 86_400_000;
const NAMED_SITES = [
  'boing-boing',
  'politico',
  'uncrate',
  'the-daily-wtf',
  'cool-material',
  'xkcd',
];
const pictureDir = 'local/pictures';

// A fresh file each run, so every story is imported now, not left from before.
const path = 'local/live-check.db';
mkdirSync(dirname(path), { recursive: true });
rmSync(path, { force: true });
const file = new DatabaseSync(path);
const sqlite: SqliteExec = {
  all: <T>(sql: string, params: readonly unknown[] = []) =>
    Promise.resolve(file.prepare(sql).all(...params) as T[]),
  run: (sql: string, params: readonly unknown[] = []) => {
    file.prepare(sql).run(...params);
    return Promise.resolve();
  },
};
createAdapter().sqlite = sqlite;
const db = createTypedDB(collections);

const failures: string[] = [];
const now = Date.now();
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

for (const id of NAMED_SITES) {
  const site = catalog.siteById.get(id);
  if (!site) {
    failures.push(`${id}: not in the catalog`);
    continue;
  }
  const r = await ingestFeed(db, site, now);
  const stories = await db.getDocs(collections.readerStory, { siteId: id });
  const newest = Math.max(0, ...stories.map((s) => s.publishedAt));
  const windowDays = id === 'xkcd' && newest < now - 7 * DAY_MS ? 14 : 7;
  const ok = stories.length > 0 && newest >= now - windowDays * DAY_MS;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${id.padEnd(14)} ${r.status.padEnd(12)} ${String(stories.length).padStart(2)} stories, newest ${stories.length ? day(newest) : 'none'} (window ${windowDays} days)${r.error ? `  error: ${r.error}` : ''}`,
  );
  if (!ok)
    failures.push(
      `${id}: no story from the last ${windowDays} days (${stories.length} stories)`,
    );
}

// xkcd pictures: prepare every stored story, then compare with the source.
const comics = await db.getDocs(collections.readerStory, { siteId: 'xkcd' });
const jobs: string[] = [];
await readerPrepare(
  {
    db,
    now: Date.now(),
    imageUrl: (key) => join(pictureDir, key),
    enqueue: (storyId) => {
      jobs.push(storyId);
      return Promise.resolve();
    },
  },
  'live-check',
  comics.map((s) => s._id),
);
for (const storyId of jobs) {
  await prepareStory(db, storyId, {
    images: undefined,
    allowImages: () => Promise.resolve(false),
    codec: wasmCodec,
    fetcher: safeFetch,
    storage: {
      put: (_bucket, key, body) => {
        const out = join(pictureDir, key);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(
          out,
          body instanceof ArrayBuffer ? new Uint8Array(body) : body,
        );
        return Promise.resolve(out);
      },
    },
  });
}

for (const c of comics) {
  const s = await db.getDoc(collections.readerStory, c._id);
  const label = `xkcd ${c.title.slice(0, 40)}`;
  if (!s?.imageSrc) {
    failures.push(`${label}: no picture in the feed`);
    console.log(`FAIL  ${label}: no picture in the feed`);
    continue;
  }
  const src = await safeFetch(s.imageSrc, {
    timeoutMs: 10_000,
    maxBytes: 15 * 1024 * 1024,
  });
  const info = imageSize(src.bytes);
  const expected = info ? Math.min(info.width, PICTURE_MAX_WIDTH) : null;
  const ok =
    s.imageState === 'ready' &&
    s.imageKey !== null &&
    expected !== null &&
    s.imageW === expected;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label.padEnd(46)} ${s.imageState} ${s.imageKey ?? '(no WebP)'} ${s.imageW ?? '?'}x${s.imageH ?? '?'}, source ${info ? `${info.type} ${info.width}x${info.height}` : 'unreadable'}`,
  );
  if (!ok)
    failures.push(
      `${label}: picture ${s.imageState}, width ${s.imageW ?? 'none'}, expected ${expected ?? 'unknown'}`,
    );
}
if (comics.length === 0) failures.push('xkcd: no stories to check pictures on');

if (failures.length) {
  console.log(`\n${failures.length} failed:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(
  `\nAll six named sites have recent stories; ${comics.length} xkcd pictures converted at full width.`,
);
process.exit(0);
