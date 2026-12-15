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
import type { ReaderDb } from './db';
import { READER_PICTURE_BUCKET, READER_PICTURE_PREFIX } from './pictureBucket';

/** Stories stay this long after they were published. */
export const STORY_TTL_MS = 30 * 24 * 3_600_000;
/** Hard cap on continuation steps per daily run. */
export const MAX_PRUNE_ROUNDS = 60;

export interface PictureStorage {
  delete(bucket: StorageBucket, key: string): Promise<void>;
}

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

const StoryRow = z.object({ id: z.string(), imageKey: z.string().nullable() });
const UserRow = z.object({ userId: z.string() });
const BatchRow = z.object({ id: z.string(), data: z.string() });
const IdRow = z.object({ id: z.string() });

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
  o: Required<Pick<PruneOptions, 'exec' | 'storage' | 'now' | 'batchSize'>>,
  skipIds: Set<string>,
): Promise<boolean> {
  const found = await rows(
    o.exec,
    StoryRow,
    `SELECT s._id AS id, json_extract(s.data,'$.imageKey') AS imageKey
     FROM "readerStory" s
     WHERE json_extract(s.data,'$.publishedAt') < ?
       AND s._id NOT ${IN_JSON}
       AND NOT EXISTS (
         SELECT 1 FROM "readerSaved" v
         WHERE json_extract(v.data,'$.storyId') = s._id)
     LIMIT ?`,
    [o.now - STORY_TTL_MS, JSON.stringify([...skipIds]), o.batchSize],
  );
  const gone: string[] = [];
  const pending = [...found];
  const worker = async (): Promise<void> => {
    for (let s = pending.shift(); s !== undefined; s = pending.shift()) {
      if (s.imageKey !== null) {
        if (!s.imageKey.startsWith(READER_PICTURE_PREFIX)) {
          // Not ours: never delete an arbitrary public object. The row still goes.
          console.warn(
            `[reader/retention] story ${s.id}: picture key ${s.imageKey} is outside ${READER_PICTURE_PREFIX}; not deleted`,
          );
        } else {
          try {
            await o.storage.delete(READER_PICTURE_BUCKET, s.imageKey);
          } catch (error) {
            // Keep the row so tomorrow's run retries the picture.
            console.error(
              `[reader/retention] picture ${s.imageKey} not deleted: ${error instanceof Error ? error.message : String(error)}`,
            );
            skipIds.add(s.id);
            continue;
          }
        }
      }
      gone.push(s.id);
    }
  };
  await Promise.all(Array.from({ length: PICTURE_CONCURRENCY }, worker));
  await deleteIds(o.exec, 'readerStory', gone);
  return found.length >= o.batchSize;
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
  const skipStories = new Set<string>();
  for (let more = true; more;) {
    if (used >= maxBatches) return { done: false };
    used++;
    more = await pruneStories(
      { exec: o.exec, storage: o.storage, now: o.now, batchSize },
      skipStories,
    );
    if (more && clock() >= deadline) return { done: false };
  }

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
