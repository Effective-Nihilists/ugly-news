/**
 * Import a few sites into the local SQLite file (as ingest-local does), then
 * call readerPrepare for their newest stories with picture work, running each
 * readerPrepareStory job inline. Node has no Images binding, so this exercises
 * the fallback WASM codec. Pictures are written to `local/pictures/` instead of
 * R2, so they can be opened and checked by eye.
 *
 * Run (the hook makes `.wasm` imports compiled modules, as `ugly-app dev` does):
 *   pnpm exec tsx --import ./node_modules/ugly-app/dist/cli/wasmImportHook.js \
 *     scripts/reader/prepare-local.ts [count] [siteId ...]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import { wasmCodec } from '../../server/reader/codec-wasm';
import { ingestFeed } from '../../server/reader/ingest';
import { prepareStory, readerPrepare } from '../../server/reader/prepare';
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

// eslint-disable-next-line @typescript-eslint/dot-notation
const path = process.env['UGLY_SQLITE_PATH'] ?? 'local/reader.db';
const pictureDir = 'local/pictures';
mkdirSync(dirname(path), { recursive: true });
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

const [countArg, ...siteArgs] = process.argv.slice(2);
const count = Number(countArg ?? 10);
const siteIds = siteArgs.length
  ? siteArgs
  : ['xkcd', 'uncrate', 'boing-boing', 'smbc', 'the-verge', 'bring-a-trailer'];

const now = Date.now();
for (const id of siteIds) {
  const site = catalog.siteById.get(id);
  if (!site) throw new Error(`unknown site ${id}`);
  const r = await ingestFeed(db, site, now);
  console.log(`ingest ${id.padEnd(16)} ${r.status} saved ${r.saved}`);
}

// The newest stories with a picture still to do, a few from each site.
const perSite = Math.max(1, Math.ceil(count / siteIds.length));
const picked: string[] = [];
for (const id of siteIds) {
  const stories = await db.getDocs(collections.readerStory, { siteId: id });
  picked.push(
    ...stories
      .filter((s) => s.imageSrc !== null)
      .sort((a, b) => b.publishedAt - a.publishedAt)
      .slice(0, perSite)
      .map((s) => s._id),
  );
}
const ids = picked.slice(0, count);

const jobs: string[] = [];
const started = Date.now();
const { states } = await readerPrepare(
  {
    db,
    now: Date.now(),
    imageUrl: (key) => join(pictureDir, key),
    enqueue: (storyId) => {
      jobs.push(storyId);
      return Promise.resolve();
    },
  },
  'local-user',
  ids,
);
console.log(`readerPrepare queued ${jobs.length} of ${states.length}`);

for (const storyId of jobs) {
  const t = Date.now();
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
  const s = await db.getDoc(collections.readerStory, storyId);
  console.log(
    [
      storyId.slice(0, 40).padEnd(40),
      `${Date.now() - t} ms`.padStart(8),
      `picture ${s?.imageState}`,
      s?.imageKey
        ? `${s.imageW}x${s.imageH} ${s.imageKey}`
        : `src ${s?.imageSrc}`,
      `article ${s?.articleState}${s?.articleHtml ? ` (${s.articleHtml.length} chars)` : ''}`,
    ].join('  '),
  );
}
console.log(`done in ${Date.now() - started} ms`);
