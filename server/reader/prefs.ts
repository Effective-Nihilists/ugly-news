// Request logic for the groups screen: read and change a user's subscriptions
// and add a site by address. Database and fetcher are injected for tests.
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import type { ReaderPrefs, ReaderUserSite } from '../../shared/reader/types';
import {
  MAX_USER_SITES,
  activeSiteIds,
  addMySite,
  applyPrefsOp,
  emptyPrefs,
  stampSiteSince,
  type Prefs,
  type PrefsOp,
} from '../../shared/reader/subscriptions';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { discoverFeed, type PreviewItem } from './discover';
import { describeError, ingestFeed, type Fetcher } from './ingest';
import { safeFetch } from './safeFetch';
import { stableHash } from './select';

/** A site is "failing" once its feed has been broken this long. */
export const FAILING_AFTER_MS = 7 * 24 * 3_600_000;
const ID_READ_CHUNK = 100;

export interface UserSiteView {
  id: string;
  feedUrl: string;
  siteUrl: string;
  name: string;
}
type UserSiteDoc = ReaderUserSite;

export const userSiteId = (feedUrl: string): string =>
  `u_${stableHash(feedUrl)}`;

const builtInByFeedUrl = new Map(
  catalog.sites.map((s) => [s.feedUrl, s] as const),
);

function prefsData(p: Prefs): Prefs {
  return {
    groups: p.groups,
    siteOn: p.siteOn,
    siteOff: p.siteOff,
    mySites: p.mySites,
    onboarded: p.onboarded,
    ...(p.trackRead === undefined ? {} : { trackRead: p.trackRead }),
    ...(p.groupStories === undefined ? {} : { groupStories: p.groupStories }),
    ...(p.rankFeed === undefined ? {} : { rankFeed: p.rankFeed }),
    ...(p.batchSize === undefined ? {} : { batchSize: p.batchSize }),
    ...(p.showWhy === undefined ? {} : { showWhy: p.showWhy }),
  };
}

export async function loadPrefs(
  db: ReaderDb,
  userId: string,
): Promise<ReaderPrefs | null> {
  return withD1Retry(() => db.getDoc(collections.readerPrefs, userId));
}

/**
 * Saves `p` over `prev`. Sites that become active here start 24 hours back
 * (`stampSiteSince`), so a newly followed source brings only its last day.
 */
async function savePrefs(
  db: ReaderDb,
  userId: string,
  p: Prefs,
  prev: ReaderPrefs | null,
  now: number,
): Promise<void> {
  const doc: ReaderPrefs = {
    ...(prev ?? {}),
    ...prefsData(p),
    siteSince: stampSiteSince(
      prev ? prefsData(prev) : null,
      p,
      prev?.siteSince,
      catalog.groupById,
      now,
    ),
    _id: userId,
    userId,
    ...dbDefaults(),
  };
  await withD1Retry(() => db.setDoc(collections.readerPrefs, doc));
}

function chunked(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += ID_READ_CHUNK)
    out.push(ids.slice(i, i + ID_READ_CHUNK));
  return out;
}

async function userSitesOf(
  db: ReaderDb,
  ids: string[],
): Promise<UserSiteView[]> {
  const out: UserSiteView[] = [];
  for (const part of chunked(ids)) {
    const docs = await withD1Retry(() =>
      db.getByIds(collections.readerUserSite, part),
    );
    docs.forEach((d, i) => {
      if (d)
        out.push({
          id: part[i]!,
          feedUrl: d.feedUrl,
          siteUrl: d.siteUrl,
          name: d.name,
        });
    });
  }
  return out;
}

export async function readerPrefsGet(
  db: ReaderDb,
  userId: string,
  now: number,
): Promise<{
  prefs: Prefs;
  userSites: UserSiteView[];
  failing: { siteId: string; since: number; lastPostAt: number | null }[];
}> {
  const doc = await loadPrefs(db, userId);
  if (!doc) return { prefs: emptyPrefs(), userSites: [], failing: [] };
  const prefs = prefsData(doc);
  const userSites = await userSitesOf(db, prefs.mySites);
  const known = new Set(userSites.map((s) => s.id));
  // Active built-in sites plus the user's own that still exist.
  const ids = [...activeSiteIds(prefs, catalog.groupById)].filter(
    (id) => catalog.siteById.has(id) || known.has(id),
  );
  const failing: {
    siteId: string;
    since: number;
    lastPostAt: number | null;
  }[] = [];
  for (const part of chunked(ids)) {
    const feeds = await withD1Retry(() =>
      db.getByIds(collections.readerFeed, part),
    );
    feeds.forEach((f, i) => {
      if (f?.failingSince != null && now - f.failingSince > FAILING_AFTER_MS)
        failing.push({
          siteId: part[i]!,
          since: f.failingSince,
          lastPostAt: f.lastItemAt ?? null,
        });
    });
  }
  return { prefs, userSites, failing };
}

export async function readerPrefsSet(
  db: ReaderDb,
  userId: string,
  ops: PrefsOp[],
  now: number = Date.now(),
): Promise<{ prefs: Prefs }> {
  const doc = await loadPrefs(db, userId);
  let prefs: Prefs = doc ? prefsData(doc) : emptyPrefs();
  // A site op for an id we no longer know (a site dropped from the catalog
  // that a client still holds) does nothing; it must not fail the batch.
  const known = ops.filter(
    (op) =>
      (op.op !== 'siteOn' && op.op !== 'siteOff') ||
      catalog.siteById.has(op.siteId) ||
      prefs.mySites.includes(op.siteId),
  );
  // Validate everything first: a bad op changes nothing.
  for (const op of known) {
    if (op.op === 'subscribe' || op.op === 'unsubscribe') {
      if (!catalog.groupById.has(op.groupId))
        throw new Error(`Unknown group: ${op.groupId}`);
    } else if (op.op === 'removeMySite') {
      if (!prefs.mySites.includes(op.siteId))
        throw new Error(`Not one of your sites: ${op.siteId}`);
    }
  }
  for (const op of known) prefs = applyPrefsOp(prefs, op, catalog.groupById);
  await savePrefs(db, userId, prefs, doc, now);
  return { prefs };
}

export type SiteAddResult =
  | {
      site: UserSiteView & { builtIn: boolean };
      preview: PreviewItem[];
      note?: string;
    }
  | { error: 'no-feed' | 'unreachable' | 'limit' };

export async function readerSiteAdd(
  db: ReaderDb,
  userId: string,
  address: string,
  deps: {
    fetcher?: Fetcher;
    now?: () => number;
    /** False (the default) only checks: it finds the feed and previews it, storing nothing. */
    confirm?: boolean;
  } = {},
): Promise<SiteAddResult> {
  const fetcher = deps.fetcher ?? safeFetch;
  const now = (deps.now ?? Date.now)();
  const confirm = deps.confirm ?? false;
  const found = await discoverFeed(address, fetcher, now);
  if ('error' in found) return found;

  // A feed we already carry: turn that site on instead of making a copy.
  const builtIn = builtInByFeedUrl.get(found.feedUrl);
  if (builtIn && !confirm)
    return {
      site: {
        id: builtIn.id,
        feedUrl: builtIn.feedUrl,
        siteUrl: builtIn.siteUrl,
        name: builtIn.name,
        builtIn: true,
      },
      preview: found.preview,
    };
  if (builtIn) {
    // Load right before the save: discovery took seconds.
    const doc = await loadPrefs(db, userId);
    const next = applyPrefsOp(
      doc ? prefsData(doc) : emptyPrefs(),
      { op: 'siteOn', siteId: builtIn.id },
      catalog.groupById,
    );
    await savePrefs(db, userId, next, doc, now);
    return {
      site: {
        id: builtIn.id,
        feedUrl: builtIn.feedUrl,
        siteUrl: builtIn.siteUrl,
        name: builtIn.name,
        builtIn: true,
      },
      preview: found.preview,
    };
  }

  const id = userSiteId(found.feedUrl);
  const early = await loadPrefs(db, userId);
  if (!addMySite(early ? prefsData(early) : emptyPrefs(), id))
    return { error: 'limit' };

  const existing = await withD1Retry(() =>
    db.getDoc(collections.readerUserSite, id),
  );
  if (!confirm)
    return {
      site: {
        id,
        feedUrl: found.feedUrl,
        siteUrl: existing?.siteUrl ?? found.siteUrl,
        name: existing?.name ?? found.name,
        builtIn: false,
      },
      preview: found.preview,
    };
  const site: UserSiteDoc = {
    ...(existing ?? {}),
    _id: id,
    feedUrl: found.feedUrl,
    siteUrl: existing?.siteUrl ?? found.siteUrl,
    name: existing?.name ?? found.name,
    ...dbDefaults(),
  };
  if (!existing)
    await withD1Retry(() => db.setDoc(collections.readerUserSite, site));

  // Re-read the prefs right before saving so a change made meanwhile survives.
  const doc = await loadPrefs(db, userId);
  const next = addMySite(doc ? prefsData(doc) : emptyPrefs(), id);
  if (!next) return { error: 'limit' };
  await savePrefs(db, userId, next, doc, now);

  // Fetch it once so it has stories at once. A broken feed does not fail the
  // add; the user sees a note and the failing list picks it up later.
  let note: string | undefined;
  const hasFeed = await withD1Retry(() =>
    db.getDoc(collections.readerFeed, id),
  );
  if (!hasFeed) {
    try {
      const r = await ingestFeed(
        db,
        { id, feedUrl: site.feedUrl },
        now,
        fetcher,
      );
      if (r.status === 'failed') note = 'The first check of this feed failed.';
    } catch (error) {
      console.error(`[reader] first check of ${id}: ${describeError(error)}`);
      note = 'The first check of this feed failed.';
    }
  }
  return {
    site: {
      id,
      feedUrl: site.feedUrl,
      siteUrl: site.siteUrl,
      name: site.name,
      builtIn: false,
    },
    preview: found.preview,
    ...(note ? { note } : {}),
  };
}

export { MAX_USER_SITES };
