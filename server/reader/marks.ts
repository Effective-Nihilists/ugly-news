// Read marks and saved stories. A readerMark call appends ONE batch row however
// many ops it carries; the merged state is computed on read (latest `at` per
// story wins, a tie goes to read). The daily job folds each user's batches into
// one with compactMarks.
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import {
  MARK_MAX_SKEW_MS,
  MARK_TTL_MS,
  mergeMarks,
  type MarkOp,
} from '../../shared/reader/marks';
import type { ReaderMarkBatch } from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';

const PAGE = 500;

/** Every page of a listing, 500 rows at a time. */
async function allPages<T>(page: (skip: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let skip = 0; ; skip += PAGE) {
    const rows = await withD1Retry(() => page(skip));
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

async function batchesFor(
  db: ReaderDb,
  userId: string,
): Promise<ReaderMarkBatch[]> {
  return allPages((skip) =>
    db.getDocs(collections.readerMarkBatch, { userId }, { limit: PAGE, skip }),
  );
}

function recent(ops: MarkOp[], now: number): MarkOp[] {
  return ops.filter((o) => o.at >= now - MARK_TTL_MS);
}

/** Append one batch for the call. Future stamps beyond 5 minutes clamp to now. */
export async function readerMark(
  db: ReaderDb,
  userId: string,
  ops: MarkOp[],
  now: number,
): Promise<{ ok: true }> {
  const limit = now + MARK_MAX_SKEW_MS;
  const doc: ReaderMarkBatch = {
    _id: crypto.randomUUID(),
    userId,
    ops: ops.map((o) => ({ s: o.s, r: o.r, at: o.at > limit ? now : o.at })),
    at: now,
    ...dbDefaults(),
  };
  await withD1Retry(() => db.setDoc(collections.readerMarkBatch, doc));
  return { ok: true };
}

/** Ids whose merged state is read, ignoring ops older than 30 days. */
export async function readIdsFor(
  db: ReaderDb,
  userId: string,
  now: number = Date.now(),
): Promise<Set<string>> {
  const batches = await batchesFor(db, userId);
  const merged = mergeMarks(batches.map((b) => ({ ops: recent(b.ops, now) })));
  const ids = new Set<string>();
  for (const [id, m] of merged) if (m.read) ids.add(id);
  return ids;
}

/**
 * Replace the user's batches with one holding the merged ops from the last 30
 * days. The new batch is written first, and only the batches that were read are
 * deleted, so a crash or a mark arriving mid-way cannot lose anything.
 */
export async function compactMarks(
  db: ReaderDb,
  userId: string,
  now: number,
): Promise<void> {
  const batches = await batchesFor(db, userId);
  if (batches.length === 0) return;
  const merged = mergeMarks(batches.map((b) => ({ ops: recent(b.ops, now) })));
  const ops: MarkOp[] = [...merged].map(([s, m]) => ({
    s,
    r: m.read,
    at: m.at,
  }));
  const doc: ReaderMarkBatch = {
    _id: crypto.randomUUID(),
    userId,
    ops,
    at: now,
    ...dbDefaults(),
  };
  await withD1Retry(() => db.setDoc(collections.readerMarkBatch, doc));
  for (const b of batches)
    await withD1Retry(() => db.deleteDoc(collections.readerMarkBatch, b._id));
}

/**
 * Users holding at least `min` batches. The framework query API cannot group,
 * so this reads every batch doc and counts userIds in memory (fine at this size;
 * revisit if marks grow past a few hundred thousand rows).
 */
export async function usersWithManyBatches(
  db: ReaderDb,
  min = 2,
): Promise<string[]> {
  const rows = await allPages((skip) =>
    db.getDocs(collections.readerMarkBatch, {}, { limit: PAGE, skip }),
  );
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.userId, (counts.get(r.userId) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= min).map(([u]) => u);
}

export const savedId = (userId: string, storyId: string): string =>
  `${userId}_${storyId}`;

/** Save or unsave. Saving twice keeps one row; an unknown story is rejected. */
export async function readerSave(
  db: ReaderDb,
  userId: string,
  storyId: string,
  saved: boolean,
  now: number,
): Promise<{ saved: boolean }> {
  const id = savedId(userId, storyId);
  if (!saved) {
    await withD1Retry(() => db.deleteDoc(collections.readerSaved, id));
    return { saved: false };
  }
  const story = await withD1Retry(() =>
    db.getDoc(collections.readerStory, storyId),
  );
  if (!story) throw new Error('Story not found');
  await withD1Retry(() =>
    db.setDoc(collections.readerSaved, {
      _id: id,
      userId,
      storyId,
      savedAt: now,
      ...dbDefaults(),
    }),
  );
  return { saved: true };
}

export async function readerSavedIds(
  db: ReaderDb,
  userId: string,
): Promise<Set<string>> {
  const rows = await allPages((skip) =>
    db.getDocs(collections.readerSaved, { userId }, { limit: PAGE, skip }),
  );
  return new Set(rows.map((r) => r.storyId));
}
