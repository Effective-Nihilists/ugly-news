import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/reader/queue', () => ({
  enqueueTask: async () => {},
}));

import type { ReaderDb } from '../../../server/reader/db';
import {
  readerPrefsGet,
  readerPrefsSet,
  readerSiteAdd,
  userSiteId,
} from '../../../server/reader/prefs';
import type { SafeFetchResult } from '../../../server/reader/safeFetch';
import { dueSiteIds } from '../../../server/reader/workers';
import { catalog } from '../../../shared/reader/catalog';

const NOW = Date.UTC(2026, 11, 14, 12);
const DAY = 24 * 3_600_000;
type Row = Record<string, unknown> & { _id: string };

function memDb() {
  const tables = new Map<string, Map<string, Row>>();
  const table = (c: { name: string }) => {
    let t = tables.get(c.name);
    if (!t) tables.set(c.name, (t = new Map()));
    return t;
  };
  const writes: string[] = [];
  const db = {
    getDoc: async (c: { name: string }, id: string) => table(c).get(id) ?? null,
    getByIds: async (c: { name: string }, ids: string[]) =>
      ids.map((id) => table(c).get(id) ?? null),
    getDocs: async (
      c: { name: string },
      _f: unknown,
      o?: { limit?: number; skip?: number },
    ) => [...table(c).values()].slice(o?.skip ?? 0).slice(0, o?.limit ?? 1e9),
    setDoc: async (c: { name: string }, doc: Row) => {
      writes.push(c.name);
      table(c).set(doc._id, doc);
      return true;
    },
  };
  return {
    db: db as unknown as ReaderDb,
    table: (name: string) => table({ name }),
    writes,
  };
}

const RSS = `<rss version="2.0"><channel><title>Blog</title><link>https://blog.example/</link>
<item><title>A</title><link>https://blog.example/a</link><guid>a</guid><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
const feedRes = (url: string): SafeFetchResult => ({
  status: 200,
  url,
  headers: new Headers({ 'content-type': 'application/rss+xml' }),
  bytes: new TextEncoder().encode(RSS),
});
const okFetcher = async (url: string) => feedRes(url);

const firstSite = catalog.sites[0]!;
const firstGroup = catalog.groups[0]!;

describe('readerPrefsGet / Set', () => {
  it('returns default prefs without writing for a new user', async () => {
    const m = memDb();
    const r = await readerPrefsGet(m.db, 'u1', NOW);
    expect(r.prefs).toEqual({
      groups: [],
      siteOn: [],
      siteOff: [],
      mySites: [],
      onboarded: false,
    });
    expect(r.userSites).toEqual([]);
    expect(m.writes).toEqual([]);
  });

  it('keeps the ranking prefs', async () => {
    const m = memDb();
    await readerPrefsSet(m.db, 'u1', [
      { op: 'rankFeed', on: false },
      { op: 'showWhy', on: false },
      { op: 'batchSize', size: 20 },
    ]);
    const r = await readerPrefsGet(m.db, 'u1', NOW);
    expect(r.prefs.rankFeed).toBe(false);
    expect(r.prefs.showWhy).toBe(false);
    expect(r.prefs.batchSize).toBe(20);
  });

  it('applies ops and persists them', async () => {
    const m = memDb();
    const r = await readerPrefsSet(m.db, 'u1', [
      { op: 'subscribe', groupId: firstGroup.id },
      { op: 'onboarded' },
    ]);
    expect(r.prefs.groups).toEqual([firstGroup.id]);
    expect((await readerPrefsGet(m.db, 'u1', NOW)).prefs.onboarded).toBe(true);
  });

  it('skips site ops for ids not in the catalog and applies the rest', async () => {
    // A client may still hold a site dropped from the catalog (newsweek was).
    const m = memDb();
    const r = await readerPrefsSet(m.db, 'u1', [
      { op: 'subscribe', groupId: firstGroup.id },
      { op: 'siteOn', siteId: 'newsweek' },
      { op: 'siteOff', siteId: 'the-guardian-world' },
      { op: 'siteOff', siteId: firstSite.id },
    ]);
    expect(r.prefs.groups).toEqual([firstGroup.id]);
    expect(r.prefs.siteOn).toEqual([]);
    expect(r.prefs.siteOff).toEqual([firstSite.id]);
    expect((await readerPrefsGet(m.db, 'u1', NOW)).prefs.siteOff).toEqual([
      firstSite.id,
    ]);
  });

  it('rejects unknown groups and changes nothing', async () => {
    const m = memDb();
    await expect(
      readerPrefsSet(m.db, 'u1', [{ op: 'subscribe', groupId: 'nope' }]),
    ).rejects.toThrow(/Unknown group/);
    expect(m.writes).toEqual([]);
  });

  it('lists active sites failing for more than 7 days', async () => {
    const m = memDb();
    await readerPrefsSet(m.db, 'u1', [{ op: 'siteOn', siteId: firstSite.id }]);
    const feed = (failingSince: number) => ({
      _id: firstSite.id,
      failingSince,
      lastItemAt: NOW - 20 * DAY,
    });
    m.table('readerFeed').set(firstSite.id, feed(NOW - 6 * DAY));
    expect((await readerPrefsGet(m.db, 'u1', NOW)).failing).toEqual([]);
    m.table('readerFeed').set(firstSite.id, feed(NOW - 8 * DAY));
    expect((await readerPrefsGet(m.db, 'u1', NOW)).failing).toEqual([
      {
        siteId: firstSite.id,
        since: NOW - 8 * DAY,
        lastPostAt: NOW - 20 * DAY,
      },
    ]);
  });
});

describe('newly followed sources start a day back', () => {
  it('stamps the sites a change turns on, and keeps the rest', async () => {
    const m = memDb();
    await readerPrefsSet(
      m.db,
      'u1',
      [{ op: 'subscribe', groupId: firstGroup.id }],
      NOW - 5 * DAY,
    );
    const first = m.table('readerPrefs').get('u1')!['siteSince'] as Record<
      string,
      number
    >;
    for (const id of firstGroup.siteIds) expect(first[id]).toBe(NOW - 6 * DAY);

    const other = catalog.sites.find(
      (s) => !firstGroup.siteIds.includes(s.id),
    )!;
    await readerPrefsSet(m.db, 'u1', [{ op: 'siteOn', siteId: other.id }], NOW);
    const after = m.table('readerPrefs').get('u1')!['siteSince'] as Record<
      string,
      number
    >;
    expect(after[other.id]).toBe(NOW - DAY);
    expect(after[firstGroup.siteIds[0]!]).toBe(NOW - 6 * DAY);
  });

  it('a site added by address starts a day back', async () => {
    const m = memDb();
    const r = await readerSiteAdd(m.db, 'u1', 'https://blog.example/', {
      fetcher: okFetcher,
      now: () => NOW,
      confirm: true,
    });
    if ('error' in r) throw new Error(r.error);
    const since = m.table('readerPrefs').get('u1')!['siteSince'] as Record<
      string,
      number
    >;
    expect(since[r.site.id]).toBe(NOW - DAY);
  });
});

describe('removeMySite', () => {
  it("removes the caller's site, frees the cap, and rejects others", async () => {
    const m = memDb();
    await readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
      fetcher: okFetcher,
      now: () => NOW,
      confirm: true,
    });
    const id = userSiteId('https://blog.example/feed');
    await expect(
      readerPrefsSet(m.db, 'u2', [{ op: 'removeMySite', siteId: id }]),
    ).rejects.toThrow(/Not one of your sites/);
    const r = await readerPrefsSet(m.db, 'u1', [
      { op: 'removeMySite', siteId: id },
    ]);
    expect(r.prefs.mySites).toEqual([]);
  });
});

describe('removeMySite and the cap', () => {
  it('lets a user at 100 add after removing one', async () => {
    const m = memDb();
    const ids = Array.from({ length: 100 }, (_, i) => `u_${i}`);
    m.table('readerPrefs').set('u1', {
      _id: 'u1',
      userId: 'u1',
      groups: [],
      siteOn: [],
      siteOff: [],
      mySites: ids,
      onboarded: true,
    });
    const add = () =>
      readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
        fetcher: okFetcher,
        now: () => NOW,
        confirm: true,
      });
    expect(await add()).toEqual({ error: 'limit' });
    await readerPrefsSet(m.db, 'u1', [{ op: 'removeMySite', siteId: 'u_0' }]);
    const r = await add();
    expect('error' in r).toBe(false);
  });
});

describe('readerSiteAdd', () => {
  let m: ReturnType<typeof memDb>;
  beforeEach(() => {
    m = memDb();
  });

  it('creates a shared user site, adds it to mySites and ingests once', async () => {
    const fetcher = vi.fn(okFetcher);
    const r = await readerSiteAdd(m.db, 'u1', 'blog.example/feed', {
      fetcher,
      now: () => NOW,
      confirm: true,
    });
    if ('error' in r) throw new Error(r.error);
    const id = userSiteId('https://blog.example/feed');
    expect(r.site).toMatchObject({ id, name: 'Blog', builtIn: false });
    expect(r.preview).toHaveLength(1);
    expect(m.table('readerUserSite').get(id)).toMatchObject({
      feedUrl: 'https://blog.example/feed',
    });
    expect(m.table('readerStory').size).toBe(1);
    const prefs = (await readerPrefsGet(m.db, 'u1', NOW)).prefs;
    expect(prefs.mySites).toEqual([id]);

    // A second user shares the site and does not re-ingest.
    const calls = fetcher.mock.calls.length;
    await readerSiteAdd(m.db, 'u2', 'https://blog.example/feed', {
      fetcher,
      now: () => NOW,
      confirm: true,
    });
    expect(m.table('readerUserSite').size).toBe(1);
    expect(fetcher.mock.calls.length).toBe(calls + 1); // discovery only
  });

  it('a check without confirm previews the site and stores nothing', async () => {
    const fetcher = vi.fn(okFetcher);
    const r = await readerSiteAdd(m.db, 'u1', 'blog.example/feed', {
      fetcher,
      now: () => NOW,
    });
    if ('error' in r) throw new Error(r.error);
    expect(r.site).toMatchObject({
      id: userSiteId('https://blog.example/feed'),
      name: 'Blog',
      builtIn: false,
    });
    expect(r.preview.map((p) => p.title)).toEqual(['A']);
    expect(m.writes).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1); // discovery only, no ingest
  });

  it('a check of a feed we carry does not turn it on', async () => {
    const r = await readerSiteAdd(m.db, 'u1', firstSite.feedUrl, {
      fetcher: okFetcher,
      now: () => NOW,
    });
    if ('error' in r) throw new Error(r.error);
    expect(r.site).toMatchObject({ id: firstSite.id, builtIn: true });
    expect(m.writes).toEqual([]);
  });

  it('a check says when there is no feed or the user is at the limit', async () => {
    const page = async (url: string): Promise<SafeFetchResult> => ({
      status: 200,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      bytes: new TextEncoder().encode('<html><body>Hi</body></html>'),
    });
    expect(
      await readerSiteAdd(m.db, 'u1', 'https://nofeed.example/', {
        fetcher: page,
        now: () => NOW,
      }),
    ).toEqual({ error: 'no-feed' });

    m.table('readerPrefs').set('u1', {
      _id: 'u1',
      userId: 'u1',
      groups: [],
      siteOn: [],
      siteOff: [],
      mySites: Array.from({ length: 100 }, (_, i) => `u_${i}`),
      onboarded: true,
    });
    expect(
      await readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
        fetcher: okFetcher,
        now: () => NOW,
      }),
    ).toEqual({ error: 'limit' });
    expect(m.writes).toEqual([]);
  });

  it('turns on the built-in site when the feed is one we carry', async () => {
    const r = await readerSiteAdd(m.db, 'u1', firstSite.feedUrl, {
      fetcher: okFetcher,
      now: () => NOW,
      confirm: true,
    });
    if ('error' in r) throw new Error(r.error);
    expect(r.site).toMatchObject({ id: firstSite.id, builtIn: true });
    expect(m.table('readerUserSite').size).toBe(0);
    expect((await readerPrefsGet(m.db, 'u1', NOW)).prefs.siteOn).toEqual([
      firstSite.id,
    ]);
  });

  it('refuses past 100 sites', async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `u_${i}`);
    m.table('readerPrefs').set('u1', {
      _id: 'u1',
      userId: 'u1',
      groups: [],
      siteOn: [],
      siteOff: [],
      mySites: ids,
      onboarded: true,
    });
    const r = await readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
      fetcher: okFetcher,
      now: () => NOW,
      confirm: true,
    });
    expect(r).toEqual({ error: 'limit' });
  });

  it('keeps a prefs change made after the add began', async () => {
    // The user subscribes from another tab just as the site is being stored.
    const realSetDoc = m.db.setDoc.bind(m.db);
    m.db.setDoc = (async (c: { name: string }, doc: never, o: never) => {
      if (c.name === 'readerUserSite')
        m.table('readerPrefs').set('u1', {
          _id: 'u1',
          userId: 'u1',
          groups: [firstGroup.id],
          siteOn: [],
          siteOff: [],
          mySites: [],
          onboarded: true,
        });
      return realSetDoc(c as never, doc, o);
    }) as never;
    await readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
      fetcher: okFetcher,
      now: () => NOW,
      confirm: true,
    });
    const prefs = (await readerPrefsGet(m.db, 'u1', NOW)).prefs;
    expect(prefs.groups).toEqual([firstGroup.id]);
    expect(prefs.mySites).toHaveLength(1);
  });

  it('keeps the add when the first check fails', async () => {
    let n = 0;
    const fetcher = async (url: string): Promise<SafeFetchResult> => {
      if (n++ === 0) return feedRes(url);
      throw new Error('down');
    };
    const r = await readerSiteAdd(m.db, 'u1', 'https://blog.example/feed', {
      fetcher,
      now: () => NOW,
      confirm: true,
    });
    if ('error' in r) throw new Error(r.error);
    expect(r.note).toBeTruthy();
    expect((await readerPrefsGet(m.db, 'u1', NOW)).prefs.mySites).toHaveLength(
      1,
    );
  });
});

describe('dueSiteIds with user sites', () => {
  const seedFeedsForAll = (m: ReturnType<typeof memDb>) => {
    for (const s of catalog.sites)
      m.table('readerFeed').set(s.id, { _id: s.id, nextCheckAt: NOW + DAY });
  };
  const userSite = (m: ReturnType<typeof memDb>, id: string) =>
    m.table('readerUserSite').set(id, {
      _id: id,
      feedUrl: `https://${id}.example/feed`,
      siteUrl: '',
      name: id,
    });
  const prefs = (
    m: ReturnType<typeof memDb>,
    userId: string,
    mySites: string[],
    siteOff: string[] = [],
  ) =>
    m.table('readerPrefs').set(userId, {
      _id: userId,
      userId,
      groups: [],
      siteOn: [],
      siteOff,
      mySites,
      onboarded: true,
    });

  it('includes due user sites that some user has active', async () => {
    const m = memDb();
    seedFeedsForAll(m);
    userSite(m, 'u_a');
    userSite(m, 'u_b');
    userSite(m, 'u_c');
    prefs(m, 'x', ['u_a', 'u_b'], ['u_b']);
    prefs(m, 'y', ['u_b']);
    // u_c: nobody has it; u_b active for y only
    expect((await dueSiteIds(m.db, NOW)).sort()).toEqual(['u_a', 'u_b']);
  });

  it('skips user sites that are not due and does not read prefs for them', async () => {
    const m = memDb();
    seedFeedsForAll(m);
    userSite(m, 'u_a');
    m.table('readerFeed').set('u_a', { _id: 'u_a', nextCheckAt: NOW + DAY });
    prefs(m, 'x', ['u_a']);
    expect(await dueSiteIds(m.db, NOW)).toEqual([]);
  });

  it('drops a user site every follower turned off', async () => {
    const m = memDb();
    seedFeedsForAll(m);
    userSite(m, 'u_a');
    prefs(m, 'x', ['u_a'], ['u_a']);
    expect(await dueSiteIds(m.db, NOW)).toEqual([]);
  });
});
