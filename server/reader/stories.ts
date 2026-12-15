// The story list and the reader view. The list is one raw SQL statement over
// the readerStory table (the framework stores a collection as `_id`, a `data`
// JSON column and created/updated/version; declared indexes are expressions over
// `json_extract(data,'$.field')`, written here in exactly that form so the
// planner can use them). Site ids, read ids and saved ids can run to thousands
// and D1 binds at most 100 parameters, so each list goes in as ONE JSON
// parameter read with json_each.
import { getAdapter } from 'ugly-app/server/adapter/workers';
import type { SqliteExec } from 'ugly-app/server';
import { z } from 'zod';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import { MARK_TTL_MS, UNREAD_COUNT_CAP } from '../../shared/reader/marks';
import { storyLayout } from '../../shared/reader/layout';
import { ReaderStorySchema } from '../../shared/reader/schemas';
import { activeSiteIds } from '../../shared/reader/subscriptions';
import type {
  StoryCard,
  StoryCardImageState,
  StoryFull,
} from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { readerMark, readerSavedIds, readIdsFor, savedId } from './marks';
import { loadPrefs } from './prefs';
import { plainText, wordCount } from './sanitize';

/** The pseudo group holding the sites a user added by address. */
export const MY_SITES_GROUP_ID = 'my-sites';
export const DEFAULT_LIMIT = 40;
export const MAX_LIMIT = 60;
const SNIPPET_MAX = 280;

export interface StoriesDeps {
  db: ReaderDb;
  sql: SqliteExec;
  /** Public address of an R2 key. */
  imageUrl: (key: string) => string;
  now: number;
}

/** The request-time deps: the adapter's D1/SQLite and public storage. */
export function adapterDeps(db: ReaderDb): StoriesDeps {
  const adapter = getAdapter();
  const sql = adapter.sqlite;
  if (!sql) throw new Error('[reader/stories] no SQLite/D1 backend');
  return {
    db,
    sql,
    imageUrl: (key) => adapter.storage.url('public', key),
    now: Date.now(),
  };
}

export interface StoryCursor {
  publishedAt: number;
  id: string;
}

export interface StoriesInput {
  filter: 'unread' | 'read' | 'saved';
  groupIds: string[];
  cursor?: StoryCursor | undefined;
  limit?: number | undefined;
}

export interface StoriesResult {
  stories: StoryCard[];
  nextCursor: StoryCursor | null;
  unreadCount: number;
}

// ─── SQL ─────────────────────────────────────────────────────────────────────

const f = (alias: string, field: string): string =>
  `json_extract(${alias}.data,'$.${field}')`;

const IN_JSON = 'IN (SELECT value FROM json_each(?))';

/**
 * The same article address from two followed feeds shows once: a story is
 * hidden when another story with its urlHash, on one of the same sites, was
 * seen first (ties go to the smaller id). Only the given sites count, so a copy
 * on a site the reader does not follow never hides theirs. Uses the urlHash
 * index. Takes one parameter: the site ids as JSON.
 */
const NOT_A_LATER_COPY = `NOT EXISTS (
    SELECT 1 FROM "readerStory" o
    WHERE ${f('o', 'urlHash')} = ${f('s', 'urlHash')}
      AND o._id <> s._id
      AND ${f('o', 'siteId')} ${IN_JSON}
      AND (${f('o', 'firstSeenAt')} < ${f('s', 'firstSeenAt')}
        OR (${f('o', 'firstSeenAt')} = ${f('s', 'firstSeenAt')} AND o._id < s._id)))`;

interface Where {
  sql: string;
  params: unknown[];
}

/**
 * Site filter, deduped, unread within the last 30 days. Both dates are bounded:
 * `firstSeenAt` is the real rule, and the `publishedAt` bound (same cut-off,
 * written as the index expression) turns the per-site seek on
 * idx_readerStory_siteId_publishedAt into a range, so neither the list nor the
 * count reads a site's older stories. A story first seen in the window but
 * published before it is left out.
 */
/**
 * Unread stories of `siteIds`: inside the unread window (`since`), not read,
 * and for a site with a start time in `siteSince` (a newly followed source),
 * published at or after it.
 */
function unreadWhere(
  siteIds: string[],
  readIds: string[],
  since: number,
  siteSince: Record<string, number> = {},
): Where {
  const sites = JSON.stringify(siteIds);
  return {
    sql: `${f('s', 'siteId')} ${IN_JSON}
      AND ${f('s', 'publishedAt')} >= ?
      AND ${f('s', 'firstSeenAt')} >= ?
      AND ${f('s', 'publishedAt')} >= COALESCE(
        (SELECT value FROM json_each(?) WHERE key = ${f('s', 'siteId')}), 0)
      AND s._id NOT ${IN_JSON}
      AND ${NOT_A_LATER_COPY}`,
    params: [
      sites,
      since,
      since,
      JSON.stringify(siteSince),
      JSON.stringify(readIds),
      sites,
    ],
  };
}

function readWhere(siteIds: string[], readIds: string[]): Where {
  const sites = JSON.stringify(siteIds);
  return {
    sql: `${f('s', 'siteId')} ${IN_JSON}
      AND s._id ${IN_JSON}
      AND ${NOT_A_LATER_COPY}`,
    params: [sites, JSON.stringify(readIds), sites],
  };
}

/** Saved stories, from any site; saves are explicit, so no dedupe. */
function savedWhere(savedIds: string[]): Where {
  return { sql: `s._id ${IN_JSON}`, params: [JSON.stringify(savedIds)] };
}

export const ListRowSchema = z.object({
  _id: z.string(),
  data: z.string(),
  publishedAt: z.number(),
});
const CountRowSchema = z.object({ n: z.number() });

async function listRows(
  sql: SqliteExec,
  where: Where,
  cursor: StoryCursor | undefined,
  limit: number,
): Promise<z.infer<typeof ListRowSchema>[]> {
  const params = [...where.params];
  let after = '';
  if (cursor) {
    // Keyset paging, strictly after the cursor in (publishedAt DESC, _id DESC).
    after = ` AND (${f('s', 'publishedAt')} < ? OR (${f('s', 'publishedAt')} = ? AND s._id < ?))`;
    params.push(cursor.publishedAt, cursor.publishedAt, cursor.id);
  }
  params.push(limit);
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT s._id AS _id, s.data AS data, ${f('s', 'publishedAt')} AS publishedAt
       FROM "readerStory" s
       WHERE ${where.sql}${after}
       ORDER BY ${f('s', 'publishedAt')} DESC, s._id DESC
       LIMIT ?`,
      params,
    ),
  );
  const out: z.infer<typeof ListRowSchema>[] = [];
  for (const r of rows) {
    const p = ListRowSchema.safeParse(r);
    if (p.success) out.push(p.data);
    else console.error('[reader/stories] bad list row', p.error.message);
  }
  return out;
}

/** Counts at most UNREAD_COUNT_CAP rows, so a big backlog costs no more. */
async function countRows(sql: SqliteExec, where: Where): Promise<number> {
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT COUNT(*) AS n FROM (
         SELECT 1 FROM "readerStory" s WHERE ${where.sql} LIMIT ?)`,
      [...where.params, UNREAD_COUNT_CAP],
    ),
  );
  const p = CountRowSchema.safeParse(rows[0]);
  if (!p.success) {
    console.error('[reader/stories] bad count row', p.error.message);
    return 0;
  }
  return p.data.n;
}

type StoryData = z.infer<typeof ReaderStorySchema>;

/**
 * The framework creates a d1 table (and its declared indexes) lazily, on the
 * first TypedDB access in each isolate. Raw SQL skips that, so touch the
 * collection first: a primary-key read of an id that cannot exist.
 */
async function ensureStoryTable(db: ReaderDb): Promise<void> {
  await withD1Retry(() => db.getDoc(collections.readerStory, ''));
}

function parseStory(id: string, data: string): StoryData | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    console.error(`[reader/stories] story ${id}: data is not JSON`);
    return null;
  }
  const p = ReaderStorySchema.safeParse(json);
  if (!p.success) {
    console.error(`[reader/stories] story ${id}: ${p.error.message}`);
    return null;
  }
  return p.data;
}

// ─── Cards ───────────────────────────────────────────────────────────────────

/** Plain feed text, cut at a word boundary to at most 280 characters. */
export function snippetOf(feedHtml: string): string {
  const text = plainText(feedHtml);
  if (text.length <= SNIPPET_MAX) return text;
  const room = text.slice(0, SNIPPET_MAX); // one character left for the ellipsis
  const space = room.lastIndexOf(' ');
  const cut = space > 0 ? room.slice(0, space) : room.slice(0, SNIPPET_MAX - 1);
  return `${cut.replace(/[\s.,;:!?-]+$/u, '')}…`;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Names of the user-added sites among these ids. */
async function userSiteNames(
  db: ReaderDb,
  siteIds: string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(siteIds.filter((id) => id.startsWith('u_')))];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const docs = await withD1Retry(() =>
    db.getByIds(collections.readerUserSite, ids),
  );
  docs.forEach((d, i) => {
    if (d) names.set(ids[i]!, d.name);
  });
  return names;
}

/** The picture a card shows: our stored copy, else the publisher's, none once failed. */
export function cardImage(
  s: Pick<
    StoryData,
    'imageState' | 'imageKey' | 'imageSrc' | 'imageW' | 'imageH'
  >,
  imageUrl: (key: string) => string,
): StoryCard['image'] {
  const src =
    s.imageState === 'failed'
      ? null
      : s.imageKey
        ? imageUrl(s.imageKey)
        : s.imageSrc;
  return src ? { src, w: s.imageW, h: s.imageH } : null;
}

/** The importer's `todo` reads as `pending` on a card. */
export function cardImageState(
  state: StoryData['imageState'],
): StoryCardImageState {
  return state === 'todo' ? 'pending' : state;
}

function cardOf(
  id: string,
  s: StoryData,
  deps: StoriesDeps,
  names: Map<string, string>,
  read: boolean,
  saved: boolean,
): StoryCard {
  const site = catalog.siteById.get(s.siteId);
  const image = cardImage(s, deps.imageUrl);
  const imageState = cardImageState(s.imageState);
  return {
    id,
    siteId: s.siteId,
    siteName: site?.name ?? names.get(s.siteId) ?? hostOf(s.url) ?? s.siteId,
    title: s.title,
    url: s.url,
    author: s.author,
    publishedAt: s.publishedAt,
    snippet: snippetOf(s.feedHtml),
    image,
    imageState,
    layout: storyLayout({
      comic: site?.comic ?? false,
      hasImage: image !== null,
      words: wordCount(s.feedHtml),
    }),
    read,
    saved,
  };
}

// ─── Endpoints ───────────────────────────────────────────────────────────────

/**
 * Sites the list covers, before the read/saved filter, and the user's start
 * times for newly followed ones (`siteSince`).
 */
async function listSites(
  db: ReaderDb,
  userId: string | null,
  groupIds: string[],
): Promise<{ ids: string[]; siteSince: Record<string, number> }> {
  const groupSites = (mySites: string[]): Set<string> => {
    const out = new Set<string>();
    for (const g of groupIds) {
      if (g === MY_SITES_GROUP_ID) for (const id of mySites) out.add(id);
      else
        for (const id of catalog.groupById.get(g)?.siteIds ?? []) out.add(id);
    }
    return out;
  };
  // Signed out: the chosen built-in groups, every site in them.
  if (userId === null) return { ids: [...groupSites([])], siteSince: {} };
  const prefs = await loadPrefs(db, userId);
  if (!prefs) return { ids: [], siteSince: {} };
  const siteSince = prefs.siteSince ?? {};
  const active = activeSiteIds(prefs, catalog.groupById);
  if (groupIds.length === 0) return { ids: [...active], siteSince };
  const chosen = groupSites(prefs.mySites);
  return { ids: [...active].filter((id) => chosen.has(id)), siteSince };
}

/** Most stories one "Mark all read" marks; the unread window rarely holds more. */
const MARK_ALL_MAX = 5000;

const IdRowSchema = z.object({ id: z.string() });

/**
 * The menu's "Mark all read": every story the Unread list would show now, as
 * one batch of ordinary read marks. So marking one unread again, other
 * devices and the Read list all work as for marks made one at a time.
 */
export async function readerMarkAllRead(
  deps: StoriesDeps,
  userId: string,
  input: { groupIds: string[] },
): Promise<{ marked: number }> {
  const [{ ids: siteIds, siteSince }] = await Promise.all([
    listSites(deps.db, userId, input.groupIds),
    ensureStoryTable(deps.db),
  ]);
  if (!siteIds.length) return { marked: 0 };
  const readIds = await readIdsFor(deps.db, userId, deps.now);
  const where = unreadWhere(
    siteIds,
    [...readIds],
    deps.now - MARK_TTL_MS,
    siteSince,
  );
  const rows = await withD1Retry(() =>
    deps.sql.all(
      `SELECT s._id AS id FROM "readerStory" s WHERE ${where.sql} LIMIT ?`,
      [...where.params, MARK_ALL_MAX],
    ),
  );
  const ids: string[] = [];
  for (const row of rows) {
    const p = IdRowSchema.safeParse(row);
    if (p.success) ids.push(p.data.id);
    else console.error('[reader/stories] bad id row', p.error.message);
  }
  if (!ids.length) return { marked: 0 };
  await readerMark(
    deps.db,
    userId,
    ids.map((s) => ({ s, r: true, at: deps.now })),
    deps.now,
  );
  return { marked: ids.length };
}

export async function readerStories(
  deps: StoriesDeps,
  userId: string | null,
  input: StoriesInput,
): Promise<StoriesResult> {
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const empty: StoriesResult = {
    stories: [],
    nextCursor: null,
    unreadCount: 0,
  };
  if (userId === null && input.groupIds.length === 0) return empty;

  const [{ ids: siteIds, siteSince }] = await Promise.all([
    listSites(deps.db, userId, input.groupIds),
    ensureStoryTable(deps.db),
  ]);
  const [readIds, savedIds] = userId
    ? await Promise.all([
        readIdsFor(deps.db, userId, deps.now),
        readerSavedIds(deps.db, userId),
      ])
    : [new Set<string>(), new Set<string>()];
  const since = deps.now - MARK_TTL_MS;
  const unread = unreadWhere(siteIds, [...readIds], since, siteSince);
  const unreadCount = siteIds.length ? await countRows(deps.sql, unread) : 0;

  // Signed out, nothing is read or saved.
  if (userId === null && input.filter !== 'unread')
    return { ...empty, unreadCount };

  const where =
    input.filter === 'saved'
      ? savedIds.size
        ? savedWhere([...savedIds])
        : null
      : !siteIds.length
        ? null
        : input.filter === 'read'
          ? readIds.size
            ? readWhere(siteIds, [...readIds])
            : null
          : unread;
  if (!where) return { ...empty, unreadCount };

  const rows = await listRows(deps.sql, where, input.cursor, limit);
  const parsed: { id: string; s: StoryData }[] = [];
  for (const r of rows) {
    const s = parseStory(r._id, r.data);
    if (s) parsed.push({ id: r._id, s });
  }
  const names = await userSiteNames(
    deps.db,
    parsed.map((p) => p.s.siteId),
  );
  const stories = parsed.map(({ id, s }) =>
    cardOf(id, s, deps, names, readIds.has(id), savedIds.has(id)),
  );
  const last = rows.at(-1);
  const nextCursor =
    rows.length === limit && last
      ? { publishedAt: last.publishedAt, id: last._id }
      : null;
  return { stories, nextCursor, unreadCount };
}

export async function readerStory(
  deps: StoriesDeps,
  userId: string | null,
  storyId: string,
): Promise<StoryFull | null> {
  const s = await withD1Retry(() =>
    deps.db.getDoc(collections.readerStory, storyId),
  );
  if (!s) return null;

  let read = false;
  let saved = false;
  if (userId) {
    const [readIds, savedDoc] = await Promise.all([
      readIdsFor(deps.db, userId, deps.now),
      withD1Retry(() =>
        deps.db.getDoc(collections.readerSaved, savedId(userId, storyId)),
      ),
    ]);
    read = readIds.has(storyId);
    saved = savedDoc !== null;
  }
  const names = await userSiteNames(deps.db, [s.siteId]);
  const card = cardOf(storyId, s, deps, names, read, saved);

  // The server never fetches the story's page. A summary-only feed is shown
  // as is; inside Ugly Studio the client reads the page with the user's own
  // browser session (client/reader/studioArticle.ts).
  return { ...card, html: s.feedHtml, previewOnly: !s.feedFullText };
}
