// What readers do with stories, folded into their taste (taste.ts), and the
// plain day counters that measure the ranking. One readerEngage call writes
// one taste row and one counter row, however many events it carries.
import type { SqliteExec } from 'ugly-app/server';
import { dbDefaults, type z } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import type { EngageEventSchema } from '../../shared/reader/schemas';
import { decodeVec } from './cluster';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { emptyTaste, foldEvent, type Taste } from './taste';

export type EngageEvent = z.infer<typeof EngageEventSchema>;

const IN_JSON = 'IN (SELECT value FROM json_each(?))';

/** The counter row's id: the reader and the UTC day. */
export function dayId(userId: string, now: number): string {
  return `${userId}_${new Date(now).toISOString().slice(0, 10)}`;
}

/** 1, 2, 3 for the first, second and later ranked batches; 0 for not ranked. */
export function bucketOf(b: number | undefined): number {
  return b ? Math.min(b, 3) : 0;
}

/**
 * The reader's taste, with each site's shown count from the shown row (the
 * taste row keeps only what readerEngage learns).
 */
export async function loadTaste(db: ReaderDb, userId: string): Promise<Taste> {
  const [doc, shown] = await Promise.all([
    withD1Retry(() => db.getDoc(collections.readerTaste, userId)),
    withD1Retry(() => db.getDoc(collections.readerShown, userId)),
  ]);
  const t = doc
    ? {
        interests: doc.interests,
        dislikes: doc.dislikes,
        sites: doc.sites,
        positives: doc.positives,
        updatedAt: doc.updatedAt,
      }
    : emptyTaste();
  const sites: Taste['sites'] = {};
  for (const [id, s] of Object.entries(t.sites))
    sites[id] = { shown: 0, engaged: s.engaged };
  for (const [id, n] of Object.entries(shown?.sites ?? {}))
    sites[id] = { shown: n, engaged: sites[id]?.engaged ?? 0 };
  return { ...t, sites };
}

/** Adds stories shown in a ranked batch to their sites' counts. */
export async function countShownSites(
  db: ReaderDb,
  userId: string,
  siteIds: string[],
  _now: number,
): Promise<void> {
  if (siteIds.length === 0) return;
  const doc = await withD1Retry(() =>
    db.getDoc(collections.readerShown, userId),
  );
  const sites = { ...(doc?.sites ?? {}) };
  for (const id of siteIds) sites[id] = (sites[id] ?? 0) + 1;
  await withD1Retry(() =>
    db.setDoc(collections.readerShown, {
      _id: userId,
      userId,
      sites,
      ...dbDefaults(),
    }),
  );
}

export async function saveTaste(
  db: ReaderDb,
  userId: string,
  t: Taste,
): Promise<void> {
  await withD1Retry(() =>
    db.setDoc(collections.readerTaste, {
      _id: userId,
      userId,
      ...t,
      ...dbDefaults(),
    }),
  );
}

/** Adds to the reader's counters for the day of `now`. */
export async function bumpDay(
  db: ReaderDb,
  userId: string,
  now: number,
  add: Record<string, number>,
): Promise<void> {
  if (Object.keys(add).length === 0) return;
  const id = dayId(userId, now);
  const doc = await withD1Retry(() =>
    db.getDoc(collections.readerEngageDay, id),
  );
  const counts = { ...(doc?.counts ?? {}) };
  for (const [k, n] of Object.entries(add)) counts[k] = (counts[k] ?? 0) + n;
  await withD1Retry(() =>
    db.setDoc(collections.readerEngageDay, {
      _id: id,
      userId,
      day: id.slice(userId.length + 1),
      counts,
      ...dbDefaults(),
    }),
  );
}

interface StoryInfo {
  siteId: string;
  title: string;
}

async function storyInfo(
  sql: SqliteExec,
  ids: string[],
): Promise<Map<string, StoryInfo>> {
  const rows = await withD1Retry(() =>
    sql.all<{ id: string; siteId: unknown; title: unknown }>(
      `SELECT _id AS id, json_extract(data,'$.siteId') AS siteId,
              json_extract(data,'$.title') AS title
       FROM "readerStory" WHERE _id ${IN_JSON}`,
      [JSON.stringify(ids)],
    ),
  );
  const out = new Map<string, StoryInfo>();
  for (const r of rows)
    if (typeof r.siteId === 'string' && typeof r.title === 'string')
      out.set(r.id, { siteId: r.siteId, title: r.title });
  return out;
}

/** The stories' vectors, for those still kept (readerStoryVec, 72 h). */
export async function storyVectors(
  sql: SqliteExec,
  ids: string[],
): Promise<Map<string, Int8Array>> {
  const out = new Map<string, Int8Array>();
  if (ids.length === 0) return out;
  const rows = await withD1Retry(() =>
    sql.all<{ id: string; vec: unknown }>(
      `SELECT _id AS id, json_extract(data,'$.vec') AS vec
       FROM "readerStoryVec" WHERE _id ${IN_JSON}`,
      [JSON.stringify(ids)],
    ),
  );
  for (const r of rows) {
    const v = typeof r.vec === 'string' ? decodeVec(r.vec) : null;
    if (v) out.set(r.id, v);
  }
  return out;
}

/** Ensures the tables exist on a fresh database (the framework creates on first use). */
async function ensureTables(db: ReaderDb): Promise<void> {
  await withD1Retry(() =>
    Promise.all([
      db.getDoc(collections.readerStory, ''),
      db.getDoc(collections.readerStoryVec, ''),
    ]),
  );
}

export async function readerEngage(
  db: ReaderDb,
  sql: SqliteExec,
  userId: string,
  events: EngageEvent[],
  now: number,
): Promise<{ ok: true }> {
  // One story and kind counts once per call.
  const seen = new Set<string>();
  const unique = events.filter((e) => {
    const k = `${e.s}|${e.k}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  await ensureTables(db);
  const ids = [...new Set(unique.map((e) => e.s))];
  const [info, vecs, taste] = await Promise.all([
    storyInfo(sql, ids),
    storyVectors(sql, ids),
    loadTaste(db, userId),
  ]);
  let t = taste;
  const counts: Record<string, number> = {};
  for (const e of unique) {
    const s = info.get(e.s);
    if (!s) continue;
    t = foldEvent(
      t,
      {
        storyId: e.s,
        siteId: s.siteId,
        title: s.title,
        vec: vecs.get(e.s) ?? null,
        kind: e.k,
      },
      now,
    );
    const key = `${e.k}_b${bucketOf(e.b)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  if (t !== taste) await saveTaste(db, userId, t);
  await bumpDay(db, userId, now, counts);
  return { ok: true };
}

/** "Reset what the feed has learned": the taste row goes; counters stay. */
export async function readerTasteReset(
  db: ReaderDb,
  userId: string,
): Promise<{ ok: true }> {
  await withD1Retry(() =>
    Promise.all([
      db.deleteDoc(collections.readerTaste, userId),
      db.deleteDoc(collections.readerShown, userId),
    ]),
  );
  return { ok: true };
}
