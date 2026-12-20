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
import {
  activeSiteIds,
  DEFAULT_BATCH,
} from '../../shared/reader/subscriptions';
import type {
  StoryCard,
  StoryCardImageState,
  StoryFull,
  StoryOther,
  Why,
} from '../../shared/reader/types';
import { PENDING_MAX_MS } from './clusterPass';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { readerMark, readerSavedIds, readIdsFor, savedId } from './marks';
import { loadPrefs } from './prefs';
import {
  bucketOf,
  bumpDay,
  loadTaste,
  countShownSites,
  storyVectors,
} from './engage';
import { rankBatch, type Candidate } from './taste';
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
  /** Ranked list: ids already shown this session, left out of the next batch. */
  exclude?: string[] | undefined;
  /** Ranked list: which batch this is, 1 first (for the day counters). */
  batch?: number | undefined;
}

export interface StoriesResult {
  stories: StoryCard[];
  nextCursor: StoryCursor | null;
  unreadCount: number;
  /** The list is the reader's ranked feed, served in batches. */
  ranked: boolean;
  /** Ranked: more unread stories are left after this batch. */
  more: boolean;
}

/** The ranked list scores unread stories this new; older ones top a batch up. */
export const RANK_WINDOW_MS = 48 * 3_600_000;
/** Most stories scored for one batch. */
export const RANK_CANDIDATES = 2000;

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

/**
 * Grouping (the same event from several sites, see clusterPass.ts), as seen by
 * one reader: only the group's members on the reader's own sites count.
 * `null` when the reader turned grouping off.
 */
interface Grouping {
  /** Stories still waiting for the clustering pass are listed after this. */
  pendingBefore: number;
  siteSince: Record<string, number>;
}

/** A member of s's group on one of the given sites (params: sites JSON, siteSince JSON). */
const SAME_GROUP_VISIBLE = `${f('o', 'clusterId')} = ${f('s', 'clusterId')}
      AND o._id <> s._id
      AND ${f('o', 'siteId')} ${IN_JSON}
      AND ${f('o', 'publishedAt')} >= COALESCE(
        (SELECT value FROM json_each(?) WHERE key = ${f('o', 'siteId')}), 0)`;

/**
 * The group's card is its earliest version the reader can see: a story is
 * hidden when a visible member of its group was seen first (ties: smaller id).
 * Takes the SAME_GROUP_VISIBLE parameters.
 */
const NOT_A_LATER_MEMBER = `NOT EXISTS (
    SELECT 1 FROM "readerStory" o
    WHERE ${SAME_GROUP_VISIBLE}
      AND (${f('o', 'firstSeenAt')} < ${f('s', 'firstSeenAt')}
        OR (${f('o', 'firstSeenAt')} = ${f('s', 'firstSeenAt')} AND o._id < s._id)))`;

/**
 * A group leaves Unread once any visible member is read, so a version that
 * arrives after the reader read another is never shown as new.
 * Takes the SAME_GROUP_VISIBLE parameters, then the read ids as JSON.
 */
const NO_MEMBER_READ = `NOT EXISTS (
    SELECT 1 FROM "readerStory" o
    WHERE ${SAME_GROUP_VISIBLE}
      AND o._id ${IN_JSON})`;

/** The earliest read member stands for its group in the Read list. */
const NOT_A_LATER_READ_MEMBER = `NOT EXISTS (
    SELECT 1 FROM "readerStory" o
    WHERE ${SAME_GROUP_VISIBLE}
      AND o._id ${IN_JSON}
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
  grouping: Grouping | null = null,
): Where {
  const sites = JSON.stringify(siteIds);
  const reads = JSON.stringify(readIds);
  const where: Where = {
    sql: `${f('s', 'siteId')} ${IN_JSON}
      AND ${f('s', 'publishedAt')} >= ?
      AND ${f('s', 'firstSeenAt')} >= ?
      AND ${f('s', 'publishedAt')} >= COALESCE(
        (SELECT value FROM json_each(?) WHERE key = ${f('s', 'siteId')}), 0)
      AND s._id NOT ${IN_JSON}
      AND ${NOT_A_LATER_COPY}`,
    params: [sites, since, since, JSON.stringify(siteSince), reads, sites],
  };
  if (!grouping) return where;
  const since2 = JSON.stringify(grouping.siteSince);
  return {
    sql: `${where.sql}
      AND (${f('s', 'clusterId')} IS NOT NULL OR ${f('s', 'firstSeenAt')} < ?)
      AND ${NOT_A_LATER_MEMBER}
      AND ${NO_MEMBER_READ}`,
    params: [
      ...where.params,
      grouping.pendingBefore,
      sites,
      since2,
      sites,
      since2,
      reads,
    ],
  };
}

function readWhere(
  siteIds: string[],
  readIds: string[],
  grouping: Grouping | null = null,
): Where {
  const sites = JSON.stringify(siteIds);
  const reads = JSON.stringify(readIds);
  const where: Where = {
    sql: `${f('s', 'siteId')} ${IN_JSON}
      AND s._id ${IN_JSON}
      AND ${NOT_A_LATER_COPY}`,
    params: [sites, reads, sites],
  };
  if (!grouping) return where;
  return {
    sql: `${where.sql}
      AND ${NOT_A_LATER_READ_MEMBER}`,
    params: [...where.params, sites, JSON.stringify(grouping.siteSince), reads],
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

function siteNameOf(
  s: Pick<StoryData, 'siteId' | 'url'>,
  names: Map<string, string>,
): string {
  return (
    catalog.siteById.get(s.siteId)?.name ??
    names.get(s.siteId) ??
    hostOf(s.url) ??
    s.siteId
  );
}

function cardOf(
  id: string,
  s: StoryData,
  deps: StoriesDeps,
  names: Map<string, string>,
  read: boolean,
  saved: boolean,
  others: StoryOther[] = [],
): StoryCard {
  const site = catalog.siteById.get(s.siteId);
  const image = cardImage(s, deps.imageUrl);
  const imageState = cardImageState(s.imageState);
  return {
    id,
    siteId: s.siteId,
    siteName: siteNameOf(s, names),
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
    others,
  };
}

/** Most other versions fetched for one page of cards. */
const OTHERS_MAX = 400;

interface GroupMember {
  id: string;
  s: StoryData;
}

/**
 * The other members of these groups on the reader's sites (and inside their
 * start times), oldest first, by group. Stories still waiting for the pass
 * have no group, so they never show here.
 */
async function groupMembers(
  sql: SqliteExec,
  clusterIds: string[],
  siteIds: string[],
  siteSince: Record<string, number>,
): Promise<Map<string, GroupMember[]>> {
  const out = new Map<string, GroupMember[]>();
  if (clusterIds.length === 0 || siteIds.length === 0) return out;
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT o._id AS _id, o.data AS data FROM "readerStory" o
       WHERE ${f('o', 'clusterId')} ${IN_JSON}
         AND ${f('o', 'siteId')} ${IN_JSON}
         AND ${f('o', 'publishedAt')} >= COALESCE(
           (SELECT value FROM json_each(?) WHERE key = ${f('o', 'siteId')}), 0)
       ORDER BY ${f('o', 'firstSeenAt')} ASC, o._id ASC
       LIMIT ?`,
      [
        JSON.stringify(clusterIds),
        JSON.stringify(siteIds),
        JSON.stringify(siteSince),
        OTHERS_MAX,
      ],
    ),
  );
  const seenUrls = new Map<string, Set<string>>();
  for (const r of rows) {
    const p = DataRowSchema.safeParse(r);
    if (!p.success) continue;
    const s = parseStory(p.data._id, p.data.data);
    if (!s?.clusterId) continue;
    // The same link twice in a group (two feeds of one publisher) shows once.
    const urls = seenUrls.get(s.clusterId) ?? new Set<string>();
    if (urls.has(s.urlHash)) continue;
    urls.add(s.urlHash);
    seenUrls.set(s.clusterId, urls);
    out.set(s.clusterId, [
      ...(out.get(s.clusterId) ?? []),
      { id: p.data._id, s },
    ]);
  }
  return out;
}

function othersOf(
  card: { id: string; s: StoryData },
  members: Map<string, GroupMember[]>,
  names: Map<string, string>,
  readIds: Set<string>,
): StoryOther[] {
  const group = card.s.clusterId ? members.get(card.s.clusterId) : undefined;
  if (!group) return [];
  return group
    .filter((m) => m.id !== card.id && m.s.urlHash !== card.s.urlHash)
    .map((m) => ({
      id: m.id,
      siteId: m.s.siteId,
      siteName: siteNameOf(m.s, names),
      title: m.s.title,
      url: m.s.url,
      publishedAt: m.s.publishedAt,
      snippet: snippetOf(m.s.feedHtml),
      read: readIds.has(m.id),
    }));
}

const DataRowSchema = z.object({ _id: z.string(), data: z.string() });

// ─── Endpoints ───────────────────────────────────────────────────────────────

/**
 * Sites the list covers, before the read/saved filter, and the user's start
 * times for newly followed ones (`siteSince`).
 */
async function listSites(
  db: ReaderDb,
  userId: string | null,
  groupIds: string[],
): Promise<{
  ids: string[];
  siteSince: Record<string, number>;
  group: boolean;
  /** Groups the list covers, for each story's topic (`topicFor`). */
  topics: string[];
  /** Stories per ranked batch; null when the list is not ranked. */
  rankBatch: number | null;
}> {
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
  if (userId === null)
    return {
      ids: [...groupSites([])],
      siteSince: {},
      group: true,
      topics: groupIds,
      rankBatch: null,
    };
  const prefs = await loadPrefs(db, userId);
  if (!prefs)
    return {
      ids: [],
      siteSince: {},
      group: true,
      topics: groupIds,
      rankBatch: null,
    };
  const rank =
    prefs.rankFeed === false ? null : (prefs.batchSize ?? DEFAULT_BATCH);
  const siteSince = prefs.siteSince ?? {};
  const group = prefs.groupStories !== false;
  const active = activeSiteIds(prefs, catalog.groupById);
  if (groupIds.length === 0)
    return {
      ids: [...active],
      siteSince,
      group,
      topics: prefs.groups,
      rankBatch: rank,
    };
  const chosen = groupSites(prefs.mySites);
  return {
    ids: [...active].filter((id) => chosen.has(id)),
    siteSince,
    group,
    topics: groupIds,
    rankBatch: rank,
  };
}

/**
 * The group a story is paged under: its site's first group, in catalog
 * order, among the groups the list covers; else the site's first group; a
 * site the user added is under My sites.
 */
export function topicFor(siteId: string, topics: ReadonlySet<string>): string {
  const site = catalog.siteById.get(siteId);
  if (!site) return siteId.startsWith('u_') ? MY_SITES_GROUP_ID : siteId;
  return site.groupIds.find((g) => topics.has(g)) ?? site.groupIds[0] ?? siteId;
}

function groupingFor(now: number, siteSince: Record<string, number>): Grouping {
  return { pendingBefore: now - PENDING_MAX_MS, siteSince };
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
  const [{ ids: siteIds, siteSince, group }] = await Promise.all([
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
    group ? groupingFor(deps.now, siteSince) : null,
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

interface RankPick {
  topic: string | null;
  why: Why | null;
}

const GroupCountRowSchema = z.object({ c: z.string(), n: z.number() });

/** Members of each group on the reader's sites (itself included). */
async function groupSizes(
  sql: SqliteExec,
  clusterIds: string[],
  siteIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (clusterIds.length === 0) return out;
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT ${f('o', 'clusterId')} AS c, COUNT(*) AS n FROM "readerStory" o
       WHERE ${f('o', 'clusterId')} ${IN_JSON}
         AND ${f('o', 'siteId')} ${IN_JSON}
       GROUP BY ${f('o', 'clusterId')}`,
      [JSON.stringify(clusterIds), JSON.stringify(siteIds)],
    ),
  );
  for (const r of rows) {
    const p = GroupCountRowSchema.safeParse(r);
    if (p.success) out.set(p.data.c, p.data.n);
  }
  return out;
}

/** `where`, limited to stories not yet shown and on one side of a time. */
function narrowed(
  where: Where,
  exclude: string[],
  side: 'since' | 'before',
  at: number,
): Where {
  return {
    sql: `${where.sql}
      AND ${f('s', 'publishedAt')} ${side === 'since' ? '>=' : '<'} ?
      AND s._id NOT ${IN_JSON}`,
    params: [...where.params, at, JSON.stringify(exclude)],
  };
}

/**
 * One ranked batch: the unread stories of the last RANK_WINDOW_MS, scored
 * with the reader's taste (taste.ts), best `size` first; topped up with older
 * unread stories, newest first, when too few are left. Counts what it showed.
 */
const CandRowSchema = z.object({
  _id: z.string(),
  publishedAt: z.number(),
  siteId: z.string(),
  clusterId: z.string().nullable(),
});
type CandRow = z.infer<typeof CandRowSchema>;

/**
 * The few fields scoring needs, newest first: never the story's data (its
 * feed text can run to hundreds of KB), which is read only for the stories
 * a batch returns (`rowsByIds`).
 */
async function candidateRows(
  sql: SqliteExec,
  where: Where,
  limit: number,
): Promise<CandRow[]> {
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT s._id AS _id, ${f('s', 'publishedAt')} AS publishedAt,
              ${f('s', 'siteId')} AS siteId, ${f('s', 'clusterId')} AS clusterId
       FROM "readerStory" s
       WHERE ${where.sql}
       ORDER BY ${f('s', 'publishedAt')} DESC, s._id DESC
       LIMIT ?`,
      [...where.params, limit],
    ),
  );
  const out: CandRow[] = [];
  for (const r of rows) {
    const p = CandRowSchema.safeParse(r);
    if (p.success) out.push(p.data);
    else console.error('[reader/stories] bad candidate row', p.error.message);
  }
  return out;
}

/** Full rows for these ids, in the order given. */
async function rowsByIds(
  sql: SqliteExec,
  ids: string[],
): Promise<z.infer<typeof ListRowSchema>[]> {
  if (ids.length === 0) return [];
  const rows = await withD1Retry(() =>
    sql.all(
      `SELECT s._id AS _id, s.data AS data, ${f('s', 'publishedAt')} AS publishedAt
       FROM "readerStory" s WHERE s._id ${IN_JSON}`,
      [JSON.stringify(ids)],
    ),
  );
  const byId = new Map<string, z.infer<typeof ListRowSchema>>();
  for (const r of rows) {
    const p = ListRowSchema.safeParse(r);
    if (p.success) byId.set(p.data._id, p.data);
    else console.error('[reader/stories] bad list row', p.error.message);
  }
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

/**
 * One ranked batch: the unread stories of the last RANK_WINDOW_MS, scored
 * with the reader's taste (taste.ts), best `size` first; topped up with older
 * unread stories, newest first, when too few are left. Counts what it showed
 * in the shown row and the day counters, never in the taste row, which only
 * readerEngage writes (so the two never overwrite each other).
 */
async function rankedRows(
  deps: StoriesDeps,
  userId: string,
  unread: Where,
  o: {
    siteIds: string[];
    grouping: boolean;
    size: number;
    exclude: string[];
    batch: number;
  },
): Promise<{
  rows: z.infer<typeof ListRowSchema>[];
  picks: Map<string, RankPick>;
  more: boolean;
}> {
  const cut = deps.now - RANK_WINDOW_MS;
  const exclude = o.exclude.slice(0, 3000);
  const recent = await candidateRows(
    deps.sql,
    narrowed(unread, exclude, 'since', cut),
    RANK_CANDIDATES,
  );
  const ids = recent.map((r) => r._id);
  const [vecs, sizes, taste] = await Promise.all([
    ensureVecTable(deps.db).then(() => storyVectors(deps.sql, ids)),
    o.grouping
      ? groupSizes(
          deps.sql,
          [
            ...new Set(
              recent.flatMap((r) => (r.clusterId ? [r.clusterId] : [])),
            ),
          ],
          o.siteIds,
        )
      : Promise.resolve(new Map<string, number>()),
    loadTaste(deps.db, userId),
  ]);
  const cands: Candidate[] = recent.map((r) => ({
    id: r._id,
    siteId: r.siteId,
    publishedAt: r.publishedAt,
    vec: vecs.get(r._id) ?? null,
    groupSize: r.clusterId ? (sizes.get(r.clusterId) ?? 1) : 1,
    pending: !r.clusterId,
  }));
  const ranked = rankBatch(taste, cands, o.size, deps.now);
  const picks = new Map<string, RankPick>(
    ranked.map((r) => [r.id, { topic: r.topic, why: r.why }]),
  );
  const order = ranked.map((r) => r.id);
  let more = recent.length > ranked.length;
  const room = o.size - ranked.length;
  // Older unread stories: to fill a short batch, or (one row) to know any are left.
  const older = await candidateRows(
    deps.sql,
    narrowed(unread, exclude, 'before', cut),
    room > 0 ? room + 1 : more ? 0 : 1,
  );
  more = more || older.length > room;
  const olderShown = older.slice(0, Math.max(room, 0));
  for (const r of olderShown) {
    order.push(r._id);
    picks.set(r._id, { topic: null, why: { kind: 'older' } });
  }
  const rows = await rowsByIds(deps.sql, order);
  const bySite = new Map(recent.map((r) => [r._id, r.siteId]));
  if (ranked.length > 0)
    await countShownSites(
      deps.db,
      userId,
      ranked.flatMap((r) => {
        const site = bySite.get(r.id);
        return site ? [site] : [];
      }),
      deps.now,
    );
  const counts: Record<string, number> = {};
  if (ranked.length > 0) counts[`shown_b${bucketOf(o.batch)}`] = ranked.length;
  if (olderShown.length > 0)
    counts[`shown_b${bucketOf(0)}`] = olderShown.length;
  await bumpDay(deps.db, userId, deps.now, counts);
  return { rows, picks, more };
}

async function ensureVecTable(db: ReaderDb): Promise<void> {
  await withD1Retry(() => db.getDoc(collections.readerStoryVec, ''));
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
    ranked: false,
    more: false,
  };
  if (userId === null && input.groupIds.length === 0) return empty;

  const [{ ids: siteIds, siteSince, group, topics, rankBatch: batchSize }] =
    await Promise.all([
      listSites(deps.db, userId, input.groupIds),
      ensureStoryTable(deps.db),
    ]);
  const topicSet = new Set(topics);
  const grouping = group ? groupingFor(deps.now, siteSince) : null;
  const [readIds, savedIds] = userId
    ? await Promise.all([
        readIdsFor(deps.db, userId, deps.now),
        readerSavedIds(deps.db, userId),
      ])
    : [new Set<string>(), new Set<string>()];
  const since = deps.now - MARK_TTL_MS;
  const unread = unreadWhere(siteIds, [...readIds], since, siteSince, grouping);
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
            ? readWhere(siteIds, [...readIds], grouping)
            : null
          : unread;
  if (!where) return { ...empty, unreadCount };

  const rankedList =
    userId !== null &&
    input.filter === 'unread' &&
    batchSize !== null &&
    // Only a client that asks for batches (an older one pages by cursor).
    input.batch !== undefined &&
    !input.cursor;
  let rows: z.infer<typeof ListRowSchema>[];
  let picks: Map<string, RankPick> | null = null;
  let more = false;
  if (rankedList) {
    const batch = await rankedRows(deps, userId, where, {
      siteIds,
      grouping: grouping !== null,
      size: batchSize,
      exclude: input.exclude ?? [],
      batch: input.batch ?? 1,
    });
    rows = batch.rows;
    picks = batch.picks;
    more = batch.more;
  } else {
    rows = await listRows(deps.sql, where, input.cursor, limit);
  }
  const parsed: { id: string; s: StoryData }[] = [];
  for (const r of rows) {
    const s = parseStory(r._id, r.data);
    if (s) parsed.push({ id: r._id, s });
  }
  // Other versions: not on Saved (saves are explicit, one version each).
  const members =
    grouping && input.filter !== 'saved'
      ? await groupMembers(
          deps.sql,
          [
            ...new Set(
              parsed.flatMap((p) => (p.s.clusterId ? [p.s.clusterId] : [])),
            ),
          ],
          siteIds,
          siteSince,
        )
      : new Map<string, GroupMember[]>();
  const names = await userSiteNames(deps.db, [
    ...parsed.map((p) => p.s.siteId),
    ...[...members.values()].flatMap((g) => g.map((m) => m.s.siteId)),
  ]);
  const stories = parsed.map((p) => ({
    ...cardOf(
      p.id,
      p.s,
      deps,
      names,
      readIds.has(p.id),
      savedIds.has(p.id),
      othersOf(p, members, names, readIds),
    ),
    topic: picks?.get(p.id)?.topic ?? topicFor(p.s.siteId, topicSet),
    ...(picks?.get(p.id)?.why ? { why: picks.get(p.id)!.why! } : {}),
  }));
  if (picks)
    return { stories, nextCursor: null, unreadCount, ranked: true, more };
  const last = rows.at(-1);
  const nextCursor =
    rows.length === limit && last
      ? { publishedAt: last.publishedAt, id: last._id }
      : null;
  return { stories, nextCursor, unreadCount, ranked: false, more: false };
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
  let readIds = new Set<string>();
  let members = new Map<string, GroupMember[]>();
  if (userId) {
    const [reads, savedDoc, sites] = await Promise.all([
      readIdsFor(deps.db, userId, deps.now),
      withD1Retry(() =>
        deps.db.getDoc(collections.readerSaved, savedId(userId, storyId)),
      ),
      listSites(deps.db, userId, []),
    ]);
    readIds = reads;
    read = readIds.has(storyId);
    saved = savedDoc !== null;
    // Signed out, the reader view keeps the list card's versions instead.
    if (sites.group && s.clusterId)
      members = await groupMembers(
        deps.sql,
        [s.clusterId],
        sites.ids,
        sites.siteSince,
      );
  }
  const names = await userSiteNames(deps.db, [
    s.siteId,
    ...[...members.values()].flatMap((g) => g.map((m) => m.s.siteId)),
  ]);
  const card = cardOf(
    storyId,
    s,
    deps,
    names,
    read,
    saved,
    othersOf({ id: storyId, s }, members, names, readIds),
  );

  // The server never fetches the story's page. A summary-only feed is shown
  // as is; inside Ugly Studio the client reads the page with the user's own
  // browser session (client/reader/studioArticle.ts).
  return {
    ...card,
    html: s.feedHtml,
    previewOnly: !s.feedFullText,
    leadSrc: s.imageSrc,
  };
}
