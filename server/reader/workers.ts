// The reader's worker handler map, shared by the Node entry (server/index.ts)
// and the Workers entry (server/workers.ts) so cron and queue behave the same
// on both runtimes.
import type { WorkerHandlers } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import type { cronTasks } from '../../shared/cron';
import { catalog } from '../../shared/reader/catalog';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { describeError, ingestFeed, type Fetcher } from './ingest';
import { enqueueTask } from './queue';
import { safeFetch } from './safeFetch';

/** Sites per readerFeedBatch job. */
export const FEED_BATCH_SIZE = 10;
/** Feeds fetched at once inside one job. */
export const FEED_CONCURRENCY = 4;
/**
 * A site counts as due this much before its nextCheckAt. Checks run a few
 * seconds after the cron fires and set nextCheckAt from their own clock, so
 * without slack an hourly feed would just miss the next tick and run every 2 h.
 * Must stay below ingest's IN_FLIGHT_LEASE_MS.
 */
export const DUE_SLACK_MS = 10 * 60_000;
/** Ids per readerFeed id read (D1 binds the list as one JSON parameter). */
const ID_READ_CHUNK = 100;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Site ids whose next check is due within DUE_SLACK_MS (no readerFeed row yet
 * counts as due).
 * Built-in catalog sites only for now; user-added sites with a follower join
 * here once follows exist.
 */
export async function dueSiteIds(db: ReaderDb, now: number): Promise<string[]> {
  const ids = catalog.sites.map((s) => s.id);
  const due: string[] = [];
  for (const part of chunks(ids, ID_READ_CHUNK)) {
    const feeds = await withD1Retry(() =>
      db.getByIds(collections.readerFeed, part),
    );
    part.forEach((id, i) => {
      const feed = feeds[i];
      if (!feed || feed.nextCheckAt <= now + DUE_SLACK_MS) due.push(id);
    });
  }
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

export function createReaderWorkers(
  getDb: () => ReaderDb,
  deps: { fetcher?: Fetcher; now?: () => number } = {},
): WorkerHandlers<typeof cronTasks> {
  const fetcher = deps.fetcher ?? safeFetch;
  const now = deps.now ?? Date.now;
  return {
    readerHourly: async () => {
      const due = await dueSiteIds(getDb(), now());
      for (const siteIds of chunks(due, FEED_BATCH_SIZE)) {
        await enqueueTask('readerFeedBatch', { siteIds });
      }
    },
    readerFeedBatch: async ({ siteIds }) => {
      await runFeedBatch(getDb(), siteIds, now(), fetcher);
    },
  };
}
