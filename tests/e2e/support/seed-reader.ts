/**
 * Test-only: write the reader e2e stories straight into the LOCAL SQLite file
 * the dev server reads (`UGLY_SQLITE_PATH`), and clear one test user's reader
 * state (marks, saves, prefs). Never touches D1 or any remote database: it
 * refuses any path that is not a local file with "e2e" in its name.
 *
 * Run: pnpm exec tsx tests/e2e/support/seed-reader.ts <userId> [failingSiteId]
 *
 * With a failingSiteId, that built-in site's feed is also written as failing
 * for ten days (last post twelve days ago), for the note in settings. Without
 * one, a feed an earlier run wrote that way is removed again.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import { catalog } from '../../../shared/reader/catalog';
import type { ReaderStory } from '../../../shared/reader/types';
import {
  E2E_DB_PATH,
  SEED_STORIES,
  SEED_VERSIONS,
  type SeedStory,
} from './reader-fixture';

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

const path = E2E_DB_PATH;
if (!basename(path).includes('e2e') || path.includes('://')) {
  console.error(
    `[seed-reader] refusing to write ${path}: not a local e2e file`,
  );
  process.exit(1);
}
const userId = process.argv[2];
const failingSiteId = process.argv[3];
if (!userId) {
  console.error('[seed-reader] usage: seed-reader.ts <userId>');
  process.exit(1);
}

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (p: string) => SyncDb;
};
mkdirSync(dirname(path), { recursive: true });
const file = new DatabaseSync(path);
file.prepare('PRAGMA busy_timeout = 5000').run();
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

// Touch each collection so the framework creates its table first.
await db.getDoc(collections.readerStory, '');
await db.getDoc(collections.readerMarkBatch, '');
await db.getDoc(collections.readerSaved, '');
await db.getDoc(collections.readerPrefs, '');
await db.getDoc(collections.readerFeed, '');
await db.getDoc(collections.readerInboxMail, '');
await db.getDoc(collections.readerTaste, '');
await db.getDoc(collections.readerEngageDay, '');
await db.getDoc(collections.readerShown, '');

// This file is e2e-only: every story in it is a seed story. Stories are
// rewritten in place, not deleted first, so the phone and computer specs can
// seed at the same time (each for its own account) without either one seeing
// an empty table.
const ids = [...SEED_STORIES, ...SEED_VERSIONS].map((s) => s.id);
await sqlite.run(
  `DELETE FROM "readerStory" WHERE _id NOT IN (${ids.map(() => '?').join(',')})`,
  ids,
);
await sqlite.run(
  `DELETE FROM "readerMarkBatch" WHERE json_extract(data,'$.userId') = ?`,
  [userId],
);
await sqlite.run(
  `DELETE FROM "readerSaved" WHERE json_extract(data,'$.userId') = ?`,
  [userId],
);
await sqlite.run('DELETE FROM "readerPrefs" WHERE _id = ?', [userId]);
// What the ranked feed learned, so every test starts from a cold taste.
await sqlite.run('DELETE FROM "readerTaste" WHERE _id = ?', [userId]);
await sqlite.run('DELETE FROM "readerShown" WHERE _id = ?', [userId]);
await sqlite.run(
  `DELETE FROM "readerEngageDay" WHERE json_extract(data,'$.userId') = ?`,
  [userId],
);

const now = Date.now();

function toDoc(
  s: SeedStory,
  i: number,
  group: { clusterId: string; seenAt: number } | null = null,
): ReaderStory {
  const html = s.paragraphs.map((p) => `<p>${p}</p>`).join('');
  return {
    _id: s.id,
    siteId: s.siteId,
    guidHash: s.id,
    urlHash: s.id,
    url: `https://example.com/${s.id}`,
    title: s.title,
    author: s.author ?? null,
    publishedAt: group ? group.seenAt : now - (i + 1) * 60_000,
    firstSeenAt: group ? group.seenAt : now - (i + 1) * 60_000,
    feedHtml: html,
    feedFullText: s.article !== 'preview',
    imageSrc: s.image ? s.image.src : null,
    imageKey: null,
    imageW: s.image ? s.image.w : null,
    imageH: s.image ? s.image.h : null,
    imageState: s.image ? s.image.state : 'none',
    // A pending picture stays pending: it was "just" queued.
    prepareAt: now,
    // Already grouped, as the hourly clustering pass leaves stories.
    clusterId: group ? group.clusterId : s.id,
    ...dbDefaults(),
  };
}

for (const [i, s] of SEED_STORIES.entries()) {
  await db.setDoc(collections.readerStory, toDoc(s, i));
}
// The lead (SEED_STORIES[0]) was first seen a minute ago; its versions after.
for (const [i, s] of SEED_VERSIONS.entries()) {
  await db.setDoc(
    collections.readerStory,
    toDoc(s, i, {
      clusterId: SEED_STORIES[0]!.id,
      seenAt: now - 30_000 + i * 1_000,
    }),
  );
}

// A feed an earlier run wrote as failing goes back to never checked, so
// settings shows no failing note unless this run asks for one.
const FAILING_MARK = 'e2e: failing on purpose';
if (!failingSiteId)
  await sqlite.run(
    `DELETE FROM "readerFeed" WHERE json_extract(data,'$.lastError') = ?`,
    [FAILING_MARK],
  );
if (failingSiteId) {
  const site = catalog.siteById.get(failingSiteId);
  if (!site) {
    console.error(`[seed-reader] no built-in site ${failingSiteId}`);
    process.exit(1);
  }
  const DAY = 24 * 3_600_000;
  await db.setDoc(collections.readerFeed, {
    _id: site.id,
    feedUrl: site.feedUrl,
    etag: null,
    lastModified: null,
    // Far off, so an importer run leaves it alone.
    nextCheckAt: now + 365 * DAY,
    lastOkAt: now - 12 * DAY,
    failingSince: now - 10 * DAY,
    lastError: FAILING_MARK,
    lastItemAt: now - 12 * DAY,
    dayKey: new Date(now).toISOString().slice(0, 10),
    dayCount: 0,
    postsPerDay: 1,
    ...dbDefaults(),
  });
}
// The newsletter inbox page's log: two emails, newest first.
for (const [i, m] of [
  {
    _id: 'e2e_inbox_1',
    subject: 'Markets slide as rates rise',
    outcome: 'stories' as const,
    detail: '2 stories (2 new)',
    titles: ['Markets slide', 'Oil steady'],
  },
  {
    _id: 'e2e_inbox_2',
    subject: 'Welcome aboard',
    outcome: 'skipped' as const,
    detail: 'not news',
    titles: [],
  },
].entries()) {
  await db.setDoc(collections.readerInboxMail, {
    ...m,
    receivedAt: now - i * 60_000,
    to: 'inbox@news.ugly.bot',
    from: 'crew@e2e.example',
    fromName: 'E2E Daily',
    siteId: null,
    html: `<p>Body of ${m.subject}</p>`,
    ...dbDefaults(),
  });
}

console.log(`[seed-reader] ${SEED_STORIES.length} stories in ${path}`);
process.exit(0);
