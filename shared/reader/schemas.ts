import { z } from 'zod';

// ─── Reader collections ──────────────────────────────────────────────────────
// Plain feed reader state. No AI fields: what a feed published, sanitised, plus
// the bookkeeping the importer and the story preparer need.

export const readerImageStates = [
  'none',
  'todo',
  'pending',
  'ready',
  'failed',
] as const;
export type ReaderImageState = (typeof readerImageStates)[number];

/** One imported feed item. `_id = ${siteId}_${guidHash}`. */
export const ReaderStorySchema = z.object({
  siteId: z.string(),
  guidHash: z.string(),
  /** Hash of the link without fragment, `utm_*` params or trailing slash. */
  urlHash: z.string(),
  url: z.string(),
  title: z.string(),
  author: z.string().nullable(),
  /** Publish time (epoch ms); the first-seen time when the feed gave no date. */
  publishedAt: z.number(),
  firstSeenAt: z.number(),
  /** The feed's own HTML, sanitised. */
  feedHtml: z.string(),
  /**
   * True when the feed text is the full post (150+ words). Otherwise the
   * reader shows the summary; inside Ugly Studio the client reads the page.
   */
  feedFullText: z.boolean(),
  /** The publisher's picture address; never fetched at import time. */
  imageSrc: z.string().nullable(),
  /** R2 key of our resized copy, once prepared. */
  imageKey: z.string().nullable(),
  imageW: z.number().nullable(),
  imageH: z.number().nullable(),
  imageState: z.enum(readerImageStates),
  prepareAt: z.number().nullable(),
});

/** Per-site poll state. `_id = siteId`. Created on the first check. */
export const ReaderFeedSchema = z.object({
  feedUrl: z.string(),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  nextCheckAt: z.number(),
  lastOkAt: z.number().nullable(),
  failingSince: z.number().nullable(),
  lastError: z.string().nullable(),
  /** Newest item date seen in the feed, for "last post" when nothing is new. */
  lastItemAt: z.number().nullable(),
  /** UTC day (YYYY-MM-DD) that `dayCount` counts stories for. */
  dayKey: z.string(),
  dayCount: z.number(),
  /** Estimated posts a day over the last week; sets the check interval. */
  postsPerDay: z.number(),
  /**
   * Guid hashes of undated items already taken (or passed over), newest first,
   * at most 500. An undated item is filed at its first-seen time, so once its
   * story is pruned only this list stops it returning as a new unread story.
   */
  undatedSeen: z.array(z.string()).optional(),
});

/** A site a user added by feed address. `_id = u_${hash(feedUrl)}`. */
export const ReaderUserSiteSchema = z.object({
  feedUrl: z.string(),
  siteUrl: z.string(),
  name: z.string(),
});

/** A user's subscriptions. `_id = userId`. See subscriptions.ts for the rules. */
export const ReaderPrefsSchema = z.object({
  userId: z.string(),
  groups: z.array(z.string()),
  siteOn: z.array(z.string()),
  siteOff: z.array(z.string()),
  mySites: z.array(z.string()),
  onboarded: z.boolean(),
  /**
   * Per site, the oldest story time the unread list shows: set when the site
   * becomes active, to 24 hours before then (`stampSiteSince`), so a newly
   * followed source brings only its last day. Missing for a site: no limit.
   */
  siteSince: z.record(z.string(), z.number()).optional(),
  /** Missing means yes: pages and opened stories mark read. */
  trackRead: z.boolean().optional(),
});

/** One read/unread decision. `at` is the client's time of the action. */
export const MarkOpSchema = z.object({
  s: z.string().min(1).max(200),
  r: z.boolean(),
  at: z.number(),
});

/**
 * One `readerMark` call. A call appends a single row however many ops it
 * carries, so marking costs one write per call, not one per story.
 * Merged and compacted by marks.ts. Indexed by userId.
 */
export const ReaderMarkBatchSchema = z.object({
  userId: z.string(),
  ops: z.array(MarkOpSchema),
  at: z.number(),
});

/**
 * Pictures converted through the Cloudflare Images binding on one UTC day,
 * `_id = images_${YYYY-MM-DD}`. Counts every attempt, also those turned away
 * by the daily cap, so the row shows the day's demand.
 */
export const ReaderImagesDaySchema = z.object({
  day: z.string(),
  count: z.number(),
});

/** A saved story. `_id = ${userId}_${storyId}`. Saved stories do not expire. */
export const ReaderSavedSchema = z.object({
  userId: z.string(),
  storyId: z.string(),
  savedAt: z.number(),
});
