// The daily clean-up. Stories older than 30 days (by publishedAt, which has the
// index for this sweep) go, with their pictures, unless somebody saved them;
// then each user's many mark batches fold into one. The work runs in bounded
// batches so one invocation stays inside its time budget; the caller enqueues a
// continuation while `done` is false.
import { dbDefaults } from 'ugly-app/shared';
import type { SqliteExec, StorageBucket } from 'ugly-app/server';
import { z } from 'zod';
import { collections } from '../../shared/collections';
import {
  MARK_TTL_MS,
  mergeMarks,
  type MarkOp,
} from '../../shared/reader/marks';
import { ReaderMarkBatchSchema } from '../../shared/reader/schemas';
import type { ReaderMarkBatch } from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import { describeError } from './ingest';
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
const DATED_KEY = /^reader\/img\/(\d{4}-\d{2}-\d{2})\/(.+)$/;
const FILE_ID = /^([^/]+)\.webp$/;
/** Keys deleted between deadline checks. */
const DELETE_CHUNK = 200;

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
 * that may be deleted (and whether the walk can stop). The deadline is checked
 * before every list call and between delete chunks; false when cut short.
 */
async function sweepPrefix(
  o: { storage: PictureStorage & Required<ListStorage> },
  prefix: string,
  budget: Budget,
  pick: (keys: string[]) => Promise<{ doomed: string[]; stop: boolean }>,
): Promise<boolean> {
  let cursor: string | undefined;
  for (;;) {
    if (budget.used >= budget.maxBatches) return false;
    if (budget.clock() >= budget.deadline) return false;
    const page = await o.storage.list(READER_PICTURE_BUCKET, prefix, cursor);
    // An empty listing is one cheap call, not a batch of work.
    if (page.keys.length > 0) budget.used++;
    const { doomed, stop } = await pick(page.keys);
    for (let i = 0; i < doomed.length; i += DELETE_CHUNK) {
      if (i > 0 && budget.clock() >= budget.deadline) return false;
      await deleteKeys(o.storage, doomed.slice(i, i + DELETE_CHUNK));
    }
    if (stop || page.cursor === null) return true;
    cursor = page.cursor;
  }
}

/**
 * Deletes every key in day folders older than 31 days, except pictures of
 * saved stories. False when cut short by the budget.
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
  return sweepPrefix(
    { storage: lister },
    READER_PICTURE_PREFIX,
    budget,
    async (keys) => {
      const old: { key: string; id: string | null }[] = [];
      let stop = false;
      for (const key of keys) {
        const m = DATED_KEY.exec(key);
        if (!m) continue;
        if ((m[1] ?? '') >= cutoffDay) {
          stop = true;
          break;
        }
        // Saved stories keep `<id>.webp`; anything else in an old folder goes.
        old.push({ key, id: FILE_ID.exec(m[2] ?? '')?.[1] ?? null });
      }
      const saved = await savedAmong(
        o.exec,
        old.flatMap((k) => (k.id === null ? [] : [k.id])),
      );
      return {
        doomed: old
          .filter((k) => k.id === null || !saved.has(k.id))
          .map((k) => k.key),
        stop,
      };
    },
  );
}

/**
 * Ops per compacted row. An op is about 60 bytes of JSON, so a row stays near
 * 300 KB, far inside D1's 2 MB row limit however many marks a user has.
 */
export const COMPACT_OPS_PER_ROW = 5_000;
/** Batch rows read per page while compacting one user. */
const COMPACT_PAGE = 20;
/**
 * A user's pass stops reading rows past this many ops; the rest wait for the
 * next pass. Merging is order-free (latest stamp wins), so a partial fold is
 * still correct.
 */
export const COMPACT_MAX_OPS = 50_000;

/** Up to COMPACT_MAX_OPS of one user's batches, in pages, in a stable order. */
async function readUserBatches(
  exec: SqliteExec,
  userId: string,
): Promise<{ id: string; ops: MarkOp[] }[]> {
  const batches: { id: string; ops: MarkOp[] }[] = [];
  let opCount = 0;
  for (let offset = 0; opCount < COMPACT_MAX_OPS; offset += COMPACT_PAGE) {
    const page = await rows(
      exec,
      BatchRow,
      `SELECT _id AS id, data FROM "readerMarkBatch"
       WHERE json_extract(data,'$.userId') = ?
       ORDER BY _id LIMIT ? OFFSET ?`,
      [userId, COMPACT_PAGE, offset],
    );
    for (const b of page) {
      let json: unknown;
      try {
        json = JSON.parse(b.data);
      } catch {
        console.error(
          `[reader/retention] mark batch ${b.id}: data is not JSON`,
        );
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
      opCount += p.data.ops.length;
    }
    if (page.length < COMPACT_PAGE) break;
  }
  return batches;
}

/**
 * Fold one user's batches into as few rows as fit (COMPACT_OPS_PER_ROW ops
 * each), keeping only ops for stories that exist.
 */
async function compactUser(
  o: Required<Pick<PruneOptions, 'exec' | 'db' | 'now'>>,
  userId: string,
): Promise<void> {
  const batches = await readUserBatches(o.exec, userId);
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
  // Every new row is written before any old one is deleted: a stop midway
  // leaves duplicates that merge to the same state.
  for (let i = 0; i < ops.length; i += COMPACT_OPS_PER_ROW) {
    const doc: ReaderMarkBatch = {
      _id: crypto.randomUUID(),
      userId,
      ops: ops.slice(i, i + COMPACT_OPS_PER_ROW),
      at: o.now,
      ...dbDefaults(),
    };
    await withD1Retry(() => o.db.setDoc(collections.readerMarkBatch, doc));
  }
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

  const skipUsers = new Set<string>();
  for (;;) {
    const users = await usersToCompact({ exec: o.exec, batchSize }, skipUsers);
    if (users.length === 0) break;
    if (used >= maxBatches) return { done: false };
    used++;
    for (const userId of users) {
      skipUsers.add(userId);
      try {
        await compactUser({ exec: o.exec, db: o.db, now: o.now }, userId);
      } catch (error) {
        // One user's failure must not stop everyone's clean-up; their batches
        // are left as they were and tomorrow's run tries again.
        console.error(
          `[reader/retention] compacting marks for ${userId} failed: ${describeError(error)}`,
        );
      }
    }
    if (users.length < batchSize) break;
    if (clock() >= deadline) return { done: false };
  }
  // Last, so a long picture phase can never starve the compaction.
  const budget: Budget = { used, maxBatches, deadline, clock };
  const picturesDone = await prunePictures(
    { exec: o.exec, storage: o.storage, now: o.now },
    budget,
  );
  return { done: picturesDone };
}
