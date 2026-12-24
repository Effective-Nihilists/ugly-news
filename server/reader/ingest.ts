// Fetch one feed and save its new items as readerStory rows. No AI, no
// language filter, no page scraping: the feed's own HTML, sanitised, plus the
// publisher's picture address. Every failure is recorded on the site's
// readerFeed row; none is thrown for a bad feed.
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import type { ReaderFeed, ReaderStory } from '../../shared/reader/types';
import { siteGroups } from './cluster';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { decodeFeedBytes, parseFeed, type ParsedItem } from './parseFeed';
import { safeFetch, type SafeFetchResult } from './safeFetch';
import { capHtml, sanitizeHtml, wordCount } from './sanitize';
import {
  DAILY_STORY_LIMIT,
  guidHashOf,
  importable,
  newestFirst,
  nextCheckDelayMs,
  nextUndatedSeen,
  postsPerDayOf,
  selectNewItems,
  storyTime,
  UNDATED_FIRST_IMPORT,
  urlHashOf,
  utcDayKey,
} from './select';

export type Fetcher = typeof safeFetch;

export interface IngestResult {
  status: 'ok' | 'not-modified' | 'failed';
  saved: number;
  error?: string;
}

const FEED_FETCH = { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 };
const FAILED_RETRY_MS = 3_600_000;

// Give unavailable publishers progressively more time. A publisher's
// Retry-After is a lower bound, even if it extends beyond our normal backoff.
function retryDelay(
  now: number,
  since: number | null,
  response?: SafeFetchResult,
): number {
  const hours = Math.max(0, now - (since ?? now)) / FAILED_RETRY_MS;
  const status = response?.status;
  const unavailable =
    status === 403 || status === 404 || status === 405 || status === 410;
  const base = unavailable ? 6 : status === 429 ? 2 : 1;
  const delay = Math.min(unavailable ? 24 : 12, base + hours) * FAILED_RETRY_MS;
  const hint = response?.headers.get('retry-after')?.trim();
  if (!hint) return delay;
  const requested = /^\d+$/.test(hint)
    ? Number(hint) * 1000
    : Date.parse(hint) - now;
  return Number.isSafeInteger(now + requested) && now + requested <= 8.64e15
    ? Math.max(delay, requested)
    : delay;
}
/**
 * How far a check pushes its site's nextCheckAt when it starts, so the hourly
 * tick does not queue the same site again while this check runs. Longer than
 * dueSiteIds' 10-minute slack, or the slack would see through it.
 */
export const IN_FLIGHT_LEASE_MS = 20 * 60_000;
const FULL_TEXT_WORDS = 150;
/** Feed HTML above this is cut: one pathological item must not hit D1's row limit. */
const MAX_FEED_HTML_CHARS = 200_000;

/**
 * Render an error for a log MESSAGE. Telemetry keeps only the message string,
 * so the detail has to be inline.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function freshFeed(site: { feedUrl: string }, now: number): ReaderFeed {
  return {
    _id: '',
    feedUrl: site.feedUrl,
    etag: null,
    lastModified: null,
    nextCheckAt: now,
    lastOkAt: null,
    failingSince: null,
    lastError: null,
    lastItemAt: null,
    dayKey: utcDayKey(now),
    dayCount: 0,
    postsPerDay: 0,
    ...dbDefaults(),
  };
}

export function toStory(
  siteId: string,
  item: ParsedItem,
  url: string,
  now: number,
): ReaderStory {
  const guidHash = guidHashOf(item.guid);
  const feedHtml = capHtml(sanitizeHtml(item.html, url), MAX_FEED_HTML_CHARS);
  const feedFullText = wordCount(feedHtml) >= FULL_TEXT_WORDS;
  const id = `${siteId}_${guidHash}`;
  return {
    _id: id,
    siteId,
    guidHash,
    urlHash: urlHashOf(url),
    url,
    title: item.title,
    author: item.author,
    publishedAt: storyTime(item, now),
    firstSeenAt: now,
    feedHtml,
    feedFullText,
    imageSrc: item.imageUrl,
    imageKey: null,
    imageW: null,
    imageH: null,
    imageState: item.imageUrl ? 'todo' : 'none',
    prepareAt: null,
    // Null: the hourly clustering pass files it (and the list waits for it).
    // A site that never groups (comics, satire) is its own group at once.
    clusterId: siteGroups(siteId) ? null : id,
    ...dbDefaults(),
  };
}

/**
 * What the database already holds for these items: guid hashes and link hashes
 * stored for this site. Links are checked within the site only (a republished
 * item under a new guid); a copy on another site is still stored, and the
 * read side shows one copy per reader. Guids are one batched id read;
 * links are one indexed lookup each, newest first, stopping once `room` unseen
 * items are found, so a first check of a long feed costs at most `room` lookups
 * past the duplicates.
 */
async function existingHashes(
  db: ReaderDb,
  siteId: string,
  items: ParsedItem[],
  room: number,
  now: number,
): Promise<{ guids: Set<string>; urls: Set<string> }> {
  const guids = new Set<string>();
  const urls = new Set<string>();
  const candidates = newestFirst(importable(items, now), now);
  if (candidates.length === 0 || room <= 0) return { guids, urls };

  const ids = [
    ...new Set(candidates.map((i) => `${siteId}_${guidHashOf(i.guid)}`)),
  ];
  const found = await withD1Retry(() =>
    db.getByIds(collections.readerStory, ids),
  );
  for (const doc of found) if (doc) guids.add(doc.guidHash);

  const pending = new Set<string>();
  for (const item of candidates) {
    if (pending.size >= room) break;
    if (item.url === null || guids.has(guidHashOf(item.guid))) continue;
    const h = urlHashOf(item.url);
    if (pending.has(h) || urls.has(h)) continue;
    const hit = await withD1Retry(() =>
      db.getDocs(collections.readerStory, { urlHash: h, siteId }, { limit: 1 }),
    );
    if (hit.length > 0) urls.add(h);
    else pending.add(h);
  }
  return { guids, urls };
}

async function saveFeed(db: ReaderDb, feed: ReaderFeed): Promise<void> {
  await withD1Retry(() => db.setDoc(collections.readerFeed, feed));
}

/** Fetch, parse and store one feed. Never throws for a bad feed; may for D1. */
export async function ingestFeed(
  db: ReaderDb,
  site: { id: string; feedUrl: string },
  now: number,
  fetcher: Fetcher = safeFetch,
): Promise<IngestResult> {
  const prev = await withD1Retry(() =>
    db.getDoc(collections.readerFeed, site.id),
  );
  const feed: ReaderFeed = {
    ...(prev ?? freshFeed(site, now)),
    ...(prev && prev.feedUrl !== site.feedUrl
      ? { etag: null, lastModified: null, failingSince: null, lastError: null }
      : {}),
    _id: site.id,
    feedUrl: site.feedUrl,
  };

  // Lease: written before fetching, so an overlapping hourly tick skips us.
  // A check that dies mid-run is retried once the lease lapses.
  await saveFeed(db, {
    ...feed,
    nextCheckAt: now + IN_FLIGHT_LEASE_MS,
    updated: new Date(),
  });

  const fail = async (
    error: string,
    response?: SafeFetchResult,
  ): Promise<IngestResult> => {
    console.warn(`[reader] feed ${site.id} failed (${site.feedUrl}): ${error}`);
    await saveFeed(db, {
      ...feed,
      failingSince: feed.failingSince ?? now,
      lastError: error.slice(0, 500),
      nextCheckAt: now + retryDelay(now, feed.failingSince, response),
      updated: new Date(),
    });
    return { status: 'failed', saved: 0, error };
  };

  const headers: Record<string, string> = {
    accept:
      'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
  };
  if (feed.etag) headers['if-none-match'] = feed.etag;
  if (feed.lastModified) headers['if-modified-since'] = feed.lastModified;

  // Only the fetch and parse sit inside the try: a D1 error while recording
  // the outcome must propagate, not be recorded as a feed failure.
  let res: SafeFetchResult;
  try {
    res = await fetcher(site.feedUrl, { ...FEED_FETCH, headers });
    // Some publishers reject a weighted list of XML types. Accept their
    // default representation once, then require the usual feed parser.
    if (res.status === 406 && !res.headers.has('retry-after')) {
      res = await fetcher(site.feedUrl, {
        ...FEED_FETCH,
        headers: { ...headers, accept: '*/*' },
      });
    }
  } catch (error) {
    return fail(describeError(error));
  }
  if (res.status === 304) {
    await saveFeed(db, {
      ...feed,
      nextCheckAt: now + nextCheckDelayMs(feed.postsPerDay),
      lastOkAt: now,
      failingSince: null,
      lastError: null,
      updated: new Date(),
    });
    return { status: 'not-modified', saved: 0 };
  }
  if (res.status < 200 || res.status >= 300)
    return fail(`HTTP ${res.status}`, res);
  let items: ParsedItem[];
  try {
    const text = decodeFeedBytes(res.bytes, res.headers.get('content-type'));
    items = parseFeed(text, res.url || site.feedUrl, now);
  } catch (error) {
    return fail(describeError(error));
  }
  const etag = res.headers.get('etag');
  const lastModified = res.headers.get('last-modified');

  const today = utcDayKey(now);
  const dayCount = feed.dayKey === today ? feed.dayCount : 0;
  const room = Math.max(0, DAILY_STORY_LIMIT - dayCount);
  // Undated items already taken stay out even once their story is pruned.
  // The first successful import takes only the newest few undated items.
  const undatedSeen = new Set(feed.undatedSeen ?? []);
  const firstImport = feed.lastOkAt === null;
  const existing = await existingHashes(
    db,
    site.id,
    items.filter(
      (i) => i.publishedAt !== null || !undatedSeen.has(guidHashOf(i.guid)),
    ),
    room,
    now,
  );
  const fresh = selectNewItems(items, {
    existingGuidHashes: existing.guids,
    existingUrlHashes: existing.urls,
    dayCount,
    now,
    undatedSeen,
    ...(firstImport ? { undatedLimit: UNDATED_FIRST_IMPORT } : {}),
  });

  let saved = 0;
  const stored = new Set(existing.guids);
  for (const item of fresh) {
    try {
      if (item.url === null) continue;
      const story = toStory(site.id, item, item.url, now);
      const wrote = await withD1Retry(() =>
        db.setDoc(collections.readerStory, story, { skipIfExists: true }),
      );
      stored.add(story.guidHash);
      if (wrote) saved += 1;
    } catch (error) {
      console.error(
        `[reader] failed to save item [${site.id}] ${item.url ?? '(no link)'}: ${describeError(error)}`,
      );
    }
  }

  const dated = items
    .map((i) => i.publishedAt)
    .filter((t): t is number => t !== null);
  const newest = dated.length > 0 ? Math.max(...dated) : null;
  const postsPerDay = postsPerDayOf(items, now);
  // Two checks of one site can overlap (a queue retry, a backlogged batch).
  // Each read dayCount at its start; the later writer must not lower the count
  // the other one stored, or that day's limit starts over.
  const latest = await withD1Retry(() =>
    db.getDoc(collections.readerFeed, site.id),
  );
  const storedToday = latest?.dayKey === today ? latest.dayCount : 0;
  await saveFeed(db, {
    ...feed,
    etag,
    lastModified,
    nextCheckAt: now + nextCheckDelayMs(postsPerDay),
    lastOkAt: now,
    failingSince: null,
    lastError: null,
    lastItemAt:
      newest === null
        ? feed.lastItemAt
        : Math.max(newest, feed.lastItemAt ?? newest),
    dayKey: today,
    dayCount: Math.max(storedToday, dayCount + saved),
    postsPerDay,
    undatedSeen: nextUndatedSeen(items, {
      previous: [...undatedSeen],
      stored,
      firstImport,
    }),
    updated: new Date(),
  });
  return { status: 'ok', saved };
}
