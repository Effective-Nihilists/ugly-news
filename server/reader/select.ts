// Which parsed feed items become stories, and how soon to check a feed again.
// Pure functions: the importer gathers what the database already has and passes
// it in as hash sets.
import type { ParsedItem } from './parseFeed';

export const DAILY_STORY_LIMIT = 25;
export const MAX_ITEM_AGE_MS = 30 * 24 * 3_600_000;
/** Undated items remembered per feed (readerFeed.undatedSeen). */
export const UNDATED_SEEN_MAX = 500;
/**
 * Undated items taken on a feed's first import. They are all filed at the same
 * moment, so a whole backlog would otherwise fill the top of Unread.
 */
export const UNDATED_FIRST_IMPORT = 3;

const HOUR_MS = 3_600_000;

/** 64-bit FNV-1a over the UTF-8 bytes, as 16 hex chars. Sync and Workers-safe. */
export function stableHash(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let h = 0xcbf29ce484222325n;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * The link as compared for duplicates: no fragment, no `utm_*` parameters, no
 * trailing slash. Unparseable input is compared as given.
 */
export function normalizeStoryUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.trim();
  }
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_')) u.searchParams.delete(key);
  }
  u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  const s = u.toString();
  return u.search ? s : s.replace(/\/+$/, '');
}

export function guidHashOf(guid: string): string {
  return stableHash(guid);
}

export function urlHashOf(url: string): string {
  return stableHash(normalizeStoryUrl(url));
}

/** The time a story is filed under: its date, or now when the feed gave none. */
export function storyTime(item: ParsedItem, now: number): number {
  return item.publishedAt ?? now;
}

/** Newest first; feed order breaks ties. */
export function newestFirst(items: ParsedItem[], now: number): ParsedItem[] {
  return items
    .map((item, i) => ({ item, i, t: storyTime(item, now) }))
    .sort((x, y) => y.t - x.t || x.i - y.i)
    .map((x) => x.item);
}

/** Items with a link and not older than 30 days: the ones worth a database look. */
export function importable(items: ParsedItem[], now: number): ParsedItem[] {
  return items.filter(
    (item) =>
      item.url !== null && storyTime(item, now) >= now - MAX_ITEM_AGE_MS,
  );
}

/**
 * The items to save: newest first, none older than 30 days, none whose guid or
 * normalised link this site already stored (or repeated earlier in this feed;
 * a copy on another site is kept and deduped when listing), and at
 * most `25 - dayCount` of them. Items without a link are skipped: a story needs
 * an address to open and to deduplicate on. Undated items in `undatedSeen` were
 * taken before (their story may since have been pruned) and are skipped; with
 * `undatedLimit`, at most that many undated items are taken.
 */
export function selectNewItems(
  items: ParsedItem[],
  o: {
    existingGuidHashes: Set<string>;
    existingUrlHashes: Set<string>;
    dayCount: number;
    now: number;
    undatedSeen?: Set<string>;
    undatedLimit?: number;
  },
): ParsedItem[] {
  const room = Math.max(0, DAILY_STORY_LIMIT - o.dayCount);
  const out: ParsedItem[] = [];
  const seenGuids = new Set<string>();
  const seenUrls = new Set<string>();
  let undated = 0;
  for (const item of newestFirst(importable(items, o.now), o.now)) {
    if (out.length >= room) break;
    if (item.url === null) continue;
    const g = guidHashOf(item.guid);
    const u = urlHashOf(item.url);
    if (o.existingGuidHashes.has(g) || o.existingUrlHashes.has(u)) continue;
    if (seenGuids.has(g) || seenUrls.has(u)) continue;
    if (item.publishedAt === null) {
      if (o.undatedSeen?.has(g)) continue;
      if (undated >= (o.undatedLimit ?? Infinity)) continue;
      undated += 1;
    }
    seenGuids.add(g);
    seenUrls.add(u);
    out.push(item);
  }
  return out;
}

/**
 * The feed's undatedSeen list after a check: the undated items now in the feed
 * that are stored, were just saved, or (on a first import) were passed over,
 * then the earlier list; newest first, at most UNDATED_SEEN_MAX.
 */
export function nextUndatedSeen(
  items: ParsedItem[],
  o: {
    previous: string[];
    stored: Set<string>;
    firstImport: boolean;
  },
): string[] {
  const current: string[] = [];
  for (const item of items) {
    if (item.publishedAt !== null) continue;
    const g = guidHashOf(item.guid);
    if (o.firstImport || o.stored.has(g)) current.push(g);
  }
  return [...new Set([...current, ...o.previous])].slice(0, UNDATED_SEEN_MAX);
}

/** Hourly for 2+ posts a day, every 3 hours for 0.3+, else every 6 hours. */
export function nextCheckDelayMs(postsPerDay: number): number {
  if (postsPerDay >= 2) return HOUR_MS;
  if (postsPerDay >= 0.3) return 3 * HOUR_MS;
  return 6 * HOUR_MS;
}

/** Items dated in the last 7 days (undated count as now), per day. */
export function postsPerDayOf(items: ParsedItem[], now: number): number {
  const since = now - 7 * 24 * HOUR_MS;
  return items.filter((item) => storyTime(item, now) >= since).length / 7;
}

/** UTC calendar day of `now`, YYYY-MM-DD. */
export function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}
