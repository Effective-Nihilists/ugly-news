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
  /**
   * The story's group: the same event from several sites (see
   * server/reader/cluster.ts). Null from import until the hourly clustering
   * pass sets it (the story's own id when it joined no group); missing on
   * stories imported before grouping existed. Lists leave a null story out
   * for its first two hours, so it first appears already grouped.
   */
  clusterId: z.string().nullable().optional(),
});

/**
 * A story's embedding, kept for the clustering pass's 48-hour window and
 * pruned after 72 hours. `_id` = the story id. The vector is int8, base64.
 */
export const ReaderStoryVecSchema = z.object({
  siteId: z.string(),
  publishedAt: z.number(),
  clusterId: z.string(),
  vec: z.string(),
  /** A repeating title on its own site ("Morning Edition"): never a candidate. */
  template: z.boolean(),
});

/**
 * One group of stories about the same event. `_id` = its first story's id.
 * `anchor` is the mean vector of the first members (int8, base64), frozen
 * after ANCHOR_MEMBERS so a long story cannot drift. Pruned after 72 hours.
 */
export const ReaderClusterSchema = z.object({
  firstAt: z.number(),
  members: z.number(),
  anchor: z.string(),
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

/**
 * A newsletter, made the first time its mail reaches inbox@news.ugly.bot.
 * `_id = n_<hash of key>`; `key` is the List-Id header, else the From address.
 */
export const ReaderNewsletterSchema = z.object({
  key: z.string(),
  name: z.string(),
  siteUrl: z.string(),
  from: z.string(),
  createdAt: z.number(),
});

/** What happened to an email that came to the newsletter inbox. */
export const InboxOutcomeSchema = z.enum([
  'stories',
  'skipped',
  'sign-up',
  'not-a-newsletter',
  'unknown-address',
  'error',
]);

/**
 * One email that came to the newsletter inbox, for the owner's inbox page.
 * Only the newest ones are kept (server/reader/inbox.ts).
 */
export const ReaderInboxMailSchema = z.object({
  receivedAt: z.number(),
  to: z.string(),
  from: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  outcome: InboxOutcomeSchema,
  /** Why: the skip reason, the confirm result, the error. */
  detail: z.string(),
  siteId: z.string().nullable(),
  /** The stories it became. */
  titles: z.array(z.string()),
  /** The email itself (HTML, or text in <pre>), cut to a size limit. */
  html: z.string(),
});

/** A user's subscriptions. `_id = userId`. See subscriptions.ts for the rules. */
/** Stories per ranked batch (subscriptions.ts BATCH_SIZES). */
export const BatchSizeSchema = z.union([
  z.literal(20),
  z.literal(30),
  z.literal(50),
  z.literal(100),
]);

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
  /** Missing means yes: the same story from several sites shows once. */
  groupStories: z.boolean().optional(),
  /** Missing means yes: the Unread list is ranked for the reader. */
  rankFeed: z.boolean().optional(),
  /** Stories per ranked batch; missing means DEFAULT_BATCH (100). */
  batchSize: BatchSizeSchema.optional(),
  /** Missing means yes: cards say why they are there. */
  showWhy: z.boolean().optional(),
});

/** What a reader did with a story, for the ranking (server/reader/taste.ts). */
export const EngageKindSchema = z.enum([
  'open',
  'read',
  'original',
  'save',
  'less',
  'skip',
]);

/**
 * One engagement event. `b` is the ranked batch the story came in (1 is the
 * first); 0 or missing: not from a ranked batch.
 */
export const EngageEventSchema = z.object({
  s: z.string().min(1).max(200),
  k: EngageKindSchema,
  at: z.number(),
  b: z.number().int().min(0).max(1000).optional(),
});

const TastePointSchema = z.object({
  vec: z.string(),
  weight: z.number(),
  count: z.number(),
  lastAt: z.number(),
  exampleId: z.string(),
  exampleTitle: z.string(),
  exampleWeight: z.number(),
});

/**
 * A reader's taste for the ranked feed, `_id = userId`: interest and dislike
 * points in embedding space and per-site shown/engaged counts. One row per
 * reader, rewritten on each readerEngage call; deleted by "Reset".
 */
export const ReaderTasteSchema = z.object({
  userId: z.string(),
  interests: z.array(TastePointSchema),
  dislikes: z.array(TastePointSchema),
  sites: z.record(
    z.string(),
    z.object({ shown: z.number(), engaged: z.number() }),
  ),
  positives: z.number(),
  updatedAt: z.number(),
});

/**
 * Stories each site had in the reader's ranked batches, `_id = userId`, for
 * the site prior. Written by the list, never by readerEngage, so neither
 * overwrites the other's row (the taste row is readerEngage's alone).
 */
export const ReaderShownSchema = z.object({
  userId: z.string(),
  sites: z.record(z.string(), z.number()),
});

/**
 * Plain counters for measuring the ranking, `_id = ${userId}_${YYYY-MM-DD}`
 * (UTC): `${kind}_b${bucket}` and `shown_b${bucket}`, bucket 1, 2, 3 (3 and
 * later) or 0 (not ranked).
 */
export const ReaderEngageDaySchema = z.object({
  userId: z.string(),
  day: z.string(),
  counts: z.record(z.string(), z.number()),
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
