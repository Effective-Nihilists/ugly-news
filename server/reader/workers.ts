// The reader's worker handler map, shared by the Node entry (server/index.ts)
// and the Workers entry (server/workers.ts) so cron and queue behave the same
// on both runtimes.
import {
  createEmbeddingClient,
  getAdapter,
} from 'ugly-app/server/adapter/workers';
import type { WorkerHandlers } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import type { cronTasks } from '../../shared/cron';
import { catalog } from '../../shared/reader/catalog';
import { VEC_DIMS } from './cluster';
import { runClusterPass, type Embed } from './clusterPass';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { describeError, ingestFeed, type Fetcher } from './ingest';
import { enqueueTask } from './queue';
import type { ImageCodec } from './codec';
import { takeImagesConversion } from './imagesCap';
import { prepareStories, prepareStory, type PrepareStoryDeps } from './prepare';
import { MAX_PRUNE_ROUNDS, pruneReader } from './retention';
import { safeFetch } from './safeFetch';

/** Sites per readerFeedBatch job. */
export const FEED_BATCH_SIZE = 10;
/**
 * Most site ids one chain carries in its `rest` (a queue message is capped at
 * 128 KB). More due sites than this start a second chain.
 */
export const FEED_CHAIN_MAX = 2000;
/** Feeds fetched at once inside one job. */
export const FEED_CONCURRENCY = 4;
/**
 * A site counts as due this much before its nextCheckAt. Checks run a few
 * seconds after the cron fires and set nextCheckAt from their own clock, so
 * without slack an hourly feed would just miss the next tick and run every 2 h.
 * Must stay below ingest's IN_FLIGHT_LEASE_MS.
 */
export const DUE_SLACK_MS = 10 * 60_000;
/** Passes one chain of readerClusterPass runs at most (300 stories each). */
export const MAX_CLUSTER_ROUNDS = 50;
/** Ids per readerFeed id read (D1 binds the list as one JSON parameter). */
const ID_READ_CHUNK = 100;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** User-added sites are listed in pages this big. */
const LIST_PAGE = 500;

async function listAll<T>(read: (skip: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let skip = 0; ; skip += LIST_PAGE) {
    const page = await read(skip);
    out.push(...page);
    if (page.length < LIST_PAGE) return out;
  }
}

/**
 * Site ids whose next check is due within DUE_SLACK_MS (no readerFeed row yet
 * counts as due): every built-in site, plus user-added sites that at least one
 * user has active (in mySites, not in siteOff).
 *
 * Without a follower index, activity is found by reading the readerPrefs docs.
 * That read happens only when some user-added site is due, and a user site that
 * is not due costs nothing, so a quiet hour reads no prefs at all. At this
 * app's user count reading every prefs doc on a busy hour is acceptable.
 */
export async function dueSiteIds(db: ReaderDb, now: number): Promise<string[]> {
  const isDue = (
    feed: { nextCheckAt: number; failingSince?: number | null } | null,
  ): boolean =>
    !feed ||
    feed.nextCheckAt <= now + (feed.failingSince == null ? DUE_SLACK_MS : 0);
  const readFeeds = async (ids: string[]) => {
    const out: ({
      nextCheckAt: number;
      failingSince?: number | null;
    } | null)[] = [];
    for (const part of chunks(ids, ID_READ_CHUNK)) {
      out.push(
        ...(await withD1Retry(() => db.getByIds(collections.readerFeed, part))),
      );
    }
    return out;
  };

  // Newsletters have no feed: their issues arrive by email.
  const builtIn = catalog.sites.flatMap((s) => (s.email ? [] : [s.id]));
  const builtFeeds = await readFeeds(builtIn);
  const due = builtIn.filter((_, i) => isDue(builtFeeds[i]!));

  const userSites = await listAll((skip) =>
    withD1Retry(() =>
      db.getDocs(collections.readerUserSite, {}, { limit: LIST_PAGE, skip }),
    ),
  );
  if (userSites.length === 0) return due;
  const userIds = userSites.map((s) => s._id);
  const userFeeds = await readFeeds(userIds);
  const dueUser = new Set(userIds.filter((_, i) => isDue(userFeeds[i]!)));
  if (dueUser.size === 0) return due;

  const active = new Set<string>();
  const prefs = await listAll((skip) =>
    withD1Retry(() =>
      db.getDocs(collections.readerPrefs, {}, { limit: LIST_PAGE, skip }),
    ),
  );
  for (const p of prefs) {
    const off = new Set(p.siteOff);
    for (const id of p.mySites) if (!off.has(id)) active.add(id);
  }
  for (const id of dueUser) if (active.has(id)) due.push(id);
  return due;
}

/** A built-in site by id, or a user-added one (`u_…`) from readerUserSite. */
async function resolveSite(
  db: ReaderDb,
  siteId: string,
): Promise<{ id: string; feedUrl: string } | null> {
  const builtIn = catalog.siteById.get(siteId);
  if (builtIn) return { id: builtIn.id, feedUrl: builtIn.feedUrl };
  if (!siteId.startsWith('u_')) return null;
  const user = await withD1Retry(() =>
    db.getDoc(collections.readerUserSite, siteId),
  );
  return user ? { id: siteId, feedUrl: user.feedUrl } : null;
}

/** Run ingestFeed over the sites, `FEED_CONCURRENCY` at a time; never throws. */
export async function runFeedBatch(
  db: ReaderDb,
  siteIds: string[],
  now: number,
  fetcher: Fetcher,
): Promise<void> {
  const queue = [...siteIds];
  const worker = async (): Promise<void> => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        const site = await resolveSite(db, id);
        if (!site) {
          console.warn(`[reader] unknown site ${id}; skipped`);
          continue;
        }
        await ingestFeed(db, site, now, fetcher);
      } catch (error) {
        console.error(
          `[reader] feed ${id} crashed the check: ${describeError(error)}`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: FEED_CONCURRENCY }, worker));
}

/**
 * One budgeted clean-up pass; enqueue the next step while work remains.
 * `round` is the number of this pass (1 for the cron run).
 */
async function dailyStep(
  db: ReaderDb,
  now: number,
  round: number,
): Promise<void> {
  const adapter = getAdapter();
  const exec = adapter.sqlite;
  if (!exec) {
    console.warn('[reader] no D1 binding; daily clean-up skipped');
    return;
  }
  const { done } = await pruneReader({
    exec,
    db,
    now,
    storage: {
      delete: async (bucket, key) => {
        if (!adapter.storage.delete)
          throw new Error('storage has no delete(); pictures kept');
        await adapter.storage.delete(bucket, key);
      },
      list: adapter.storage.list?.bind(adapter.storage),
    },
  });
  if (done) return;
  if (round >= MAX_PRUNE_ROUNDS) {
    console.warn(
      `[reader] clean-up stopped after ${MAX_PRUNE_ROUNDS} rounds with work left; tomorrow's run continues`,
    );
    return;
  }
  await enqueueTask('readerDailyStep', { round: round + 1 });
}

/** No fallback codec given: the picture is marked failed rather than kept pending. */
function noCodec(): Promise<ImageCodec> {
  return Promise.reject(new Error('no fallback image codec configured'));
}

export interface ReaderWorkerDeps {
  fetcher?: Fetcher;
  now?: () => number;
  /**
   * The fallback picture codec. The entries pass wasmCodec; it is injected so
   * nothing a unit test imports loads the .wasm modules.
   */
  codec?: () => Promise<ImageCodec>;
  /** Per job: the Images binding and storage. Defaults to the adapter's. */
  pictures?: () => Pick<PrepareStoryDeps, 'images' | 'storage'>;
  /** Text embeddings for grouping. Defaults to ugly.bot's embedGen. */
  embed?: Embed;
}

/** ugly.bot's embedGen (text-embedding-3-small), shortened to VEC_DIMS. */
const defaultEmbed: Embed = (texts) =>
  createEmbeddingClient().embedBatch(texts, { dimensions: VEC_DIMS });

/** Queue the grouping pass; a failure only delays grouping to the next hour. */
async function queueClusterPass(round = 1): Promise<void> {
  try {
    await enqueueTask('readerClusterPass', { round });
  } catch (error) {
    console.error(
      `[reader] could not queue the clustering pass; new stories wait for the next hour: ${describeError(error)}`,
    );
  }
}

export function createReaderWorkers(
  getDb: () => ReaderDb,
  deps: ReaderWorkerDeps = {},
): WorkerHandlers<typeof cronTasks> {
  const fetcher = deps.fetcher ?? safeFetch;
  const now = deps.now ?? Date.now;
  const codec = deps.codec ?? noCodec;
  const embed = deps.embed ?? defaultEmbed;
  const pictures =
    deps.pictures ??
    (() => {
      const adapter = getAdapter();
      return { images: adapter.images, storage: adapter.storage };
    });
  return {
    // The hour's feed checks run as a chain: one batch queued at a time, the
    // next queued when it ends, so they hold at most one queue consumer. The
    // queue takes one message per batch with no wait and up to 5 consumers
    // (.uglyapp), so a prepare job starts at once on a free one.
    readerHourly: async () => {
      const due = await dueSiteIds(getDb(), now());
      // No feed chain this hour: nothing queues the pass at its end, so queue
      // it here for stories a failed pass left waiting.
      if (due.length === 0) await queueClusterPass();
      for (const chain of chunks(due, FEED_CHAIN_MAX)) {
        await enqueueTask('readerFeedBatch', {
          siteIds: chain.slice(0, FEED_BATCH_SIZE),
          rest: chain.slice(FEED_BATCH_SIZE),
        });
      }
    },
    readerDaily: async () => {
      await dailyStep(getDb(), now(), 1);
    },
    readerDailyStep: async ({ round }) => {
      await dailyStep(getDb(), now(), round);
    },
    readerFeedBatch: async ({ siteIds, rest = [] }) => {
      await runFeedBatch(getDb(), siteIds, now(), fetcher);
      if (rest.length === 0) {
        // The hour's last batch: group what the chain imported.
        await queueClusterPass();
        return;
      }
      try {
        await enqueueTask('readerFeedBatch', {
          siteIds: rest.slice(0, FEED_BATCH_SIZE),
          rest: rest.slice(FEED_BATCH_SIZE),
        });
      } catch (error) {
        // Not thrown: a retry would check this batch's feeds again. The sites
        // left keep their due nextCheckAt, so the next hourly run takes them.
        console.error(
          `[reader] could not queue the next feed batch; ${rest.length} sites wait for the next hour: ${describeError(error)}`,
        );
      }
    },
    readerClusterPass: async ({ round = 1 }) => {
      const adapter = getAdapter();
      const sql = adapter.sqlite;
      if (!sql) {
        console.warn('[reader] no D1 binding; clustering pass skipped');
        return;
      }
      const r = await runClusterPass({ db: getDb(), sql, embed, now: now() });
      console.log(
        `[reader] clustering pass ${round}: filed ${r.filed}, embedded ${r.embedded}, joined ${r.joined}, merges ${r.merges}`,
      );
      if (!r.more) return;
      if (round >= MAX_CLUSTER_ROUNDS) {
        console.warn(
          `[reader] clustering stopped after ${MAX_CLUSTER_ROUNDS} passes with stories waiting; the next hour continues`,
        );
        return;
      }
      await queueClusterPass(round + 1);
    },
    readerPrepareStory: async ({ storyId }) => {
      const db = getDb();
      await prepareStory(db, storyId, {
        ...pictures(),
        allowImages: () => takeImagesConversion(db, now()),
        codec,
        fetcher,
      });
    },
    readerPrepareStories: async ({ storyIds }) => {
      const db = getDb();
      await prepareStories(db, storyIds, {
        ...pictures(),
        allowImages: () => takeImagesConversion(db, now()),
        codec,
        fetcher,
      });
    },
  };
}
