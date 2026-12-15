// The daily clean-up. Stories older than 30 days (by publishedAt, which has the
// index for this sweep) go, with their pictures, unless somebody saved them;
// then each user's many mark batches fold into one. The work runs in bounded
// batches so one invocation stays inside its time budget; the caller enqueues a
// continuation while `done` is false.
import { dbDefaults } from 'ugly-app/shared';
import type { SqliteExec, StorageBucket } from 'ugly-app/server';
import { z } from 'zod';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import {
  MARK_TTL_MS,
  mergeMarks,
  type MarkOp,
} from '../../shared/reader/marks';
import { ReaderMarkBatchSchema } from '../../shared/reader/schemas';
import type { ReaderMarkBatch } from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { READER_PICTURE_BUCKET, READER_PICTURE_PREFIX } from './pictureBucket';

/** Stories stay this long after they were published. */
export const STORY_TTL_MS = 30 * 24 * 3_600_000;
/** Hard cap on continuation steps per daily run. */
export const MAX_PRUNE_ROUNDS = 60;

export interface ListStorage {
  list(
    bucket: StorageBucket,
    prefix: string,
    cursor?: string,
  ): Promise<{ keys: string[]; cursor: string | null }>;
}

export interface PictureStorage {
  delete(bucket: StorageBucket, key: string): Promise<void>;
  /** Absent on an older adapter: the picture phase is then skipped. */
  list?: ListStorage['list'] | undefined;
}

const DAY_MS = 24 * 3_600_000;

/** A run stops starting new batches this long after it began (job limit 60 s). */
export const PRUNE_BUDGET_MS = 40_000;
/** Picture deletes in flight at once. */
const PICTURE_CONCURRENCY = 4;

export interface PruneOptions {
  exec: SqliteExec;
  /** For the framework to create the tables and for writing merged batches. */
  db: ReaderDb;
  storage: PictureStorage;
  now: number;
  batchSize?: number;
  maxBatches?: number;
  /** Clock time after which no new batch starts (default: start + 40 s). */
  deadlineMs?: number;
  /** The wall clock the deadline is read against (default Date.now). */
  clock?: () => number;
}

const UserRow = z.object({ userId: z.string() });
const BatchRow = z.object({ id: z.string(), data: z.string() });
const IdRow = z.object({ id: z.string() });
const StoryIdRow = z.object({ storyId: z.string() });

const IN_JSON = 'IN (SELECT value FROM json_each(?))';

async function rows<T>(
  exec: SqliteExec,
  schema: z.ZodType<T>,
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const raw = await withD1Retry(() => exec.all<unknown>(sql, params));
  return raw.flatMap((r) => {
    const p = schema.safeParse(r);
    if (p.success) return [p.data];
    console.error(`[reader/retention] bad row: ${p.error.message}`);
    return [];
  });
}

async function deleteIds(
  exec: SqliteExec,
  table: 'readerStory' | 'readerMarkBatch',
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  await withD1Retry(() =>
    exec.run(`DELETE FROM "${table}" WHERE _id ${IN_JSON}`, [
      JSON.stringify(ids),
    ]),
  );
}

/** One batch of old, unsaved stories; false when the sweep found none left. */
async function pruneStories(
  o: Required<Pick<PruneOptions, 'exec' | 'now' | 'batchSize'>>,
): Promise<boolean> {
  // Rows only: pictures live in day folders that the picture phase empties.
  const found = await rows(
    o.exec,
    IdRow,
    `SELECT s._id AS id FROM "readerStory" s
     WHERE json_extract(s.data,'$.publishedAt') < ?
       AND NOT EXISTS (
         SELECT 1 FROM "readerSaved" v
         WHERE json_extract(v.data,'$.storyId') = s._id)
     LIMIT ?`,
    [o.now - STORY_TTL_MS, o.batchSize],
  );
  await deleteIds(
    o.exec,
    'readerStory',
    found.map((r) => r.id),
  );
  return found.length >= o.batchSize;
}

// ─── Pictures ────────────────────────────────────────────────────────────────

/** Day folders older than this many days are emptied (one day of slack). */
export const PICTURE_FOLDER_TTL_DAYS = 31;
const DATED_KEY = /^reader\/img\/(\d{4}-\d{2}-\d{2})\/([^/]+)\.webp$/;
const UNDATED_KEY = /^reader\/img\/([^/]+)\.webp$/;

let warnedNoList = false;

/** Ids among `ids` that some user saved (one lookup). */
async function savedAmong(
  exec: SqliteExec,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await rows(
    exec,
    StoryIdRow,
    `SELECT DISTINCT json_extract(data,'$.storyId') AS storyId FROM "readerSaved"
     WHERE json_extract(data,'$.storyId') ${IN_JSON}`,
    [JSON.stringify(ids)],
  );
  return new Set(found.map((r) => r.storyId));
}

/** Ids among `ids` whose story row is still younger than the story TTL. */
async function freshAmong(
  exec: SqliteExec,
  ids: string[],
  now: number,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await rows(
    exec,
    IdRow,
    `SELECT _id AS id FROM "readerStory"
     WHERE _id ${IN_JSON} AND json_extract(data,'$.publishedAt') >= ?`,
    [JSON.stringify(ids), now - STORY_TTL_MS],
  );
  return new Set(found.map((r) => r.id));
}

async function deleteKeys(
  storage: PictureStorage,
  keys: string[],
): Promise<void> {
  const pending = [...keys];
  const worker = async (): Promise<void> => {
    for (let k = pending.shift(); k !== undefined; k = pending.shift()) {
      if (!k.startsWith(READER_PICTURE_PREFIX)) continue; // never outside
      try {
        await storage.delete(READER_PICTURE_BUCKET, k);
      } catch (error) {
        // Still listed tomorrow, so tomorrow's run retries it.
        console.error(
          `[reader/retention] picture ${k} not deleted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: PICTURE_CONCURRENCY }, worker));
}

interface Budget {
  used: number;
  maxBatches: number;
  deadline: number;
  clock: () => number;
}

/**
 * Walks one listing prefix a page at a time. `pick` returns the keys of a page
 * that may be deleted (and whether the walk can stop); false when cut short.
 */
async function sweepPrefix(
  o: { exec: SqliteExec; storage: PictureStorage & Required<ListStorage> },
  prefix: string,
  budget: Budget,
  pick: (keys: string[]) => Promise<{ doomed: string[]; stop: boolean }>,
): Promise<boolean> {
  let cursor: string | undefined;
  for (;;) {
    if (budget.used >= budget.maxBatches) return false;
    const page = await o.storage.list(READER_PICTURE_BUCKET, prefix, cursor);
    // An empty listing is one cheap call, not a batch of work.
    if (page.keys.length > 0) budget.used++;
    const { doomed, stop } = await pick(page.keys);
    await deleteKeys(o.storage, doomed);
    if (stop || page.cursor === null) return true;
    if (budget.clock() >= budget.deadline) return false;
    cursor = page.cursor;
  }
}

/** First letters of the site ids (a digit-led id lists by its whole id). */
function undatedPrefixes(): string[] {
  const out = new Set<string>();
  for (const id of catalog.siteById.keys())
    out.add(
      `${READER_PICTURE_PREFIX}${/^[a-z]/i.test(id) ? id.slice(0, 1) : `${id}_`}`,
    );
  return [...out].sort();
}

/**
 * Deletes pictures in day folders older than 31 days plus old undated keys,
 * except pictures of saved stories. False when cut short by the budget.
 */
async function prunePictures(
  o: {
    exec: SqliteExec;
    storage: PictureStorage;
    now: number;
  },
  budget: Budget,
): Promise<boolean> {
  const storage = o.storage;
  if (!storage.list) {
    if (!warnedNoList) {
      warnedNoList = true;
      console.warn(
        '[reader/retention] storage has no list(); picture clean-up skipped',
      );
    }
    return true;
  }
  const lister = {
    delete: storage.delete.bind(storage),
    list: storage.list.bind(storage),
  };
  const cutoffDay = new Date(o.now - PICTURE_FOLDER_TTL_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);

  // Dated folders sort oldest first, so the walk stops at the first fresh one.
  const dated = await sweepPrefix(
    { exec: o.exec, storage: lister },
    READER_PICTURE_PREFIX,
    budget,
    async (keys) => {
      const old: { key: string; id: string }[] = [];
      let stop = false;
      for (const key of keys) {
        const m = DATED_KEY.exec(key);
        if (!m) continue;
        if ((m[1] ?? '') >= cutoffDay) {
          stop = true;
          break;
        }
        old.push({ key, id: m[2] ?? '' });
      }
      const saved = await savedAmong(
        o.exec,
        old.map((k) => k.id),
      );
      return {
        doomed: old.filter((k) => !saved.has(k.id)).map((k) => k.key),
        stop,
      };
    },
  );
  if (!dated) return false;

  for (const prefix of undatedPrefixes()) {
    const ok = await sweepPrefix(
      { exec: o.exec, storage: lister },
      prefix,
      budget,
      async (keys) => {
        const undated = keys.flatMap((key) => {
          const m = UNDATED_KEY.exec(key);
          return m ? [{ key, id: m[1] ?? '' }] : [];
        });
        const ids = undated.map((k) => k.id);
        const [saved, fresh] = await Promise.all([
          savedAmong(o.exec, ids),
          freshAmong(o.exec, ids, o.now),
        ]);
        return {
          doomed: undated
            .filter((k) => !saved.has(k.id) && !fresh.has(k.id))
            .map((k) => k.key),
          stop: false,
        };
      },
    );
    if (!ok) return false;
    if (budget.clock() >= budget.deadline) return false;
  }
  return true;
}

/** Fold one user's batches into one, keeping only ops for stories that exist. */
async function compactUser(
  o: Required<Pick<PruneOptions, 'exec' | 'db' | 'now'>>,
  userId: string,
): Promise<void> {
  const rawBatches = await rows(
    o.exec,
    BatchRow,
    `SELECT _id AS id, data FROM "readerMarkBatch"
     WHERE json_extract(data,'$.userId') = ?`,
    [userId],
  );
  const batches: { id: string; ops: MarkOp[] }[] = [];
  for (const b of rawBatches) {
    let json: unknown;
    try {
      json = JSON.parse(b.data);
    } catch {
      console.error(`[reader/retention] mark batch ${b.id}: data is not JSON`);
      continue;
    }
    const p = ReaderMarkBatchSchema.safeParse(json);
    if (!p.success) {
      console.error(
        `[reader/retention] mark batch ${b.id}: ${p.error.message}`,
      );
      continue;
    }
    batches.push({ id: b.id, ops: p.data.ops });
  }
  if (batches.length < 2) return;
  const since = o.now - MARK_TTL_MS;
  const merged = mergeMarks(
    batches.map((b) => ({ ops: b.ops.filter((op) => op.at >= since) })),
  );
  const alive = new Set(
    (
      await rows(
        o.exec,
        IdRow,
        `SELECT _id AS id FROM "readerStory" WHERE _id ${IN_JSON}`,
        [JSON.stringify([...merged.keys()])],
      )
    ).map((r) => r.id),
  );
  const ops: MarkOp[] = [];
  for (const [s, m] of merged)
    if (alive.has(s)) ops.push({ s, r: m.read, at: m.at });
  // Written first: a stop midway leaves duplicates that merge to the same state.
  const doc: ReaderMarkBatch = {
    _id: crypto.randomUUID(),
    userId,
    ops,
    at: o.now,
    ...dbDefaults(),
  };
  await withD1Retry(() => o.db.setDoc(collections.readerMarkBatch, doc));
  await deleteIds(
    o.exec,
    'readerMarkBatch',
    batches.map((b) => b.id),
  );
}

/** Users that still hold more than one batch (excluding `skip`). */
async function usersToCompact(
  o: Required<Pick<PruneOptions, 'exec' | 'batchSize'>>,
  skip: Set<string>,
): Promise<string[]> {
  const found = await rows(
    o.exec,
    UserRow,
    `SELECT json_extract(data,'$.userId') AS userId FROM "readerMarkBatch"
     WHERE json_extract(data,'$.userId') NOT ${IN_JSON}
     GROUP BY userId HAVING COUNT(*) > 1 LIMIT ?`,
    [JSON.stringify([...skip]), o.batchSize],
  );
  return found.map((r) => r.userId);
}

/**
 * One budgeted pass: at most `maxBatches` batches of `batchSize` stories or
 * users. `done: false` means work remains and the caller should continue.
 */
export async function pruneReader(o: PruneOptions): Promise<{ done: boolean }> {
  const clock = o.clock ?? Date.now;
  const deadline = o.deadlineMs ?? clock() + PRUNE_BUDGET_MS;
  const batchSize = o.batchSize ?? 200;
  const maxBatches = o.maxBatches ?? 60;
  // The framework creates a table on first access; raw SQL needs it to exist.
  await withD1Retry(() => o.db.getDoc(collections.readerStory, ''));
  await withD1Retry(() => o.db.getDoc(collections.readerSaved, ''));
  await withD1Retry(() => o.db.getDoc(collections.readerMarkBatch, ''));

  let used = 0;
  for (let more = true; more;) {
    if (used >= maxBatches) return { done: false };
    used++;
    more = await pruneStories({ exec: o.exec, now: o.now, batchSize });
    if (more && clock() >= deadline) return { done: false };
  }

  const budget: Budget = { used, maxBatches, deadline, clock };
  const picturesDone = await prunePictures(
    { exec: o.exec, storage: o.storage, now: o.now },
    budget,
  );
  if (!picturesDone) return { done: false };
  used = budget.used;

  const skipUsers = new Set<string>();
  for (;;) {
    const users = await usersToCompact({ exec: o.exec, batchSize }, skipUsers);
    if (users.length === 0) return { done: true };
    if (used >= maxBatches) return { done: false };
    used++;
    for (const userId of users) {
      skipUsers.add(userId);
      await compactUser({ exec: o.exec, db: o.db, now: o.now }, userId);
    }
    if (users.length < batchSize) return { done: true };
    if (clock() >= deadline) return { done: false };
  }
}
