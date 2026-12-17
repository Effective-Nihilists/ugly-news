/**
 * Run the importer once against a local SQLite file standing in for D1 (the
 * framework's own SQLite doc store and SQL, over node:sqlite because the
 * better-sqlite3 addon is not built here) with the real network fetcher, and
 * print what landed per site. File: `UGLY_SQLITE_PATH`, default
 * `local/reader.db` (gitignored).
 *
 * Run: pnpm exec tsx scripts/reader/ingest-local.ts [siteId ...]
 * With no ids it checks every built-in site.
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import { ingestFeed } from '../../server/reader/ingest';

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
// Install the Node adapter, then point its d1 store at the file above.
createAdapter().sqlite = sqlite;
const db = createTypedDB(collections);
const ids = process.argv.slice(2);
const sites = ids.length
  ? ids.map((id) => {
      const site = catalog.siteById.get(id);
      if (!site) throw new Error(`unknown site ${id}`);
      return site;
    })
  : catalog.sites.filter((s) => !s.email); // newsletters: no feed

const now = Date.now();
for (const site of sites) {
  const r = await ingestFeed(db, site, now);
  const stored = await db.getDocs(collections.readerStory, { siteId: site.id });
  const withPicture = stored.filter((s) => s.imageState === 'todo').length;
  const fullText = stored.filter((s) => s.feedFullText).length;
  console.log(
    `${site.id.padEnd(16)} ${r.status.padEnd(12)} saved ${String(r.saved).padStart(2)}  stored ${String(stored.length).padStart(2)}  pictures ${withPicture}  full text ${fullText}${r.error ? `  error: ${r.error}` : ''}`,
  );
}
process.exit(0);
