import { beforeEach, describe, expect, it, vi } from 'vitest';

const enqueued: { name: string; input: unknown }[] = [];
vi.mock('../../../server/reader/queue', () => ({
  enqueueTask: async (name: string, input: unknown) => {
    enqueued.push({ name, input });
  },
}));

import { ingestFeed } from '../../../server/reader/ingest';
import type { SafeFetchResult } from '../../../server/reader/safeFetch';
import { createReaderWorkers } from '../../../server/reader/workers';
import type { ReaderDb } from '../../../server/reader/db';

/** Catalog sites with a feed to check (newsletters arrive by email). */
const FEED_SITES = catalog.sites.filter((s) => !s.email);
import { catalog } from '../../../shared/reader/catalog';

const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;
const FEED_URL = 'https://example.com/feed';
const site = { id: 'example', feedUrl: FEED_URL };

type Row = Record<string, unknown> & { _id: string };

/** In-memory stand-in for the D1 TypedDB: the calls the importer makes. */
function memDb(opts: { failGetDocFor?: string } = {}) {
  const tables = new Map<string, Map<string, Row>>();
  const table = (c: { name: string }) => {
    let t = tables.get(c.name);
    if (!t) tables.set(c.name, (t = new Map()));
    return t;
  };
  const db = {
    getDoc: async (c: { name: string }, id: string) => {
      if (id === opts.failGetDocFor) throw new Error(`boom for ${id}`);
      return table(c).get(id) ?? null;
    },
    getByIds: async (c: { name: string }, ids: string[]) =>
      ids.map((id) => table(c).get(id) ?? null),
    getDocs: async (
      c: { name: string },
      filter: Record<string, unknown>,
      o?: { limit?: number },
    ) =>
      [...table(c).values()]
        .filter((d) => Object.entries(filter).every(([k, v]) => d[k] === v))
        .slice(0, o?.limit ?? Infinity),
    setDoc: async (
      c: { name: string },
      doc: Row,
      o?: { skipIfExists?: boolean },
    ) => {
      if (o?.skipIfExists && table(c).has(doc._id)) return false;
      table(c).set(doc._id, doc);
      return true;
    },
  };
  return {
    db: db as unknown as ReaderDb,
    stories: () => [...table({ name: 'readerStory' }).values()],
    feed: (id: string) => table({ name: 'readerFeed' }).get(id),
    seedFeed: (row: Row) => table({ name: 'readerFeed' }).set(row._id, row),
    /** The daily clean-up deleting every story (30 days on). */
    pruneStories: () => table({ name: 'readerStory' }).clear(),
  };
}

function rss(items: string[]): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.join('')}</channel></rss>`;
}

function rssItem(
  i: number,
  o: { date?: string | null; body?: string; img?: string } = {},
): string {
  const date =
    o.date === null
      ? ''
      : `<pubDate>${o.date ?? new Date(NOW - i * HOUR).toUTCString()}</pubDate>`;
  const body = o.body ?? `Short post ${i}.`;
  const img = o.img ? `<enclosure url="${o.img}" type="image/jpeg"/>` : '';
  return `<item><title>Post ${i}</title><link>https://example.com/p/${i}</link><guid>g${i}</guid>${date}<description><![CDATA[<p>${body}</p>]]></description>${img}</item>`;
}

function ok(
  xml: string,
  headers: Record<string, string> = {},
): SafeFetchResult {
  return {
    status: 200,
    url: FEED_URL,
    headers: new Headers({ 'content-type': 'application/rss+xml', ...headers }),
    bytes: new TextEncoder().encode(xml),
  };
}

function fetcherOf(fn: (url: string) => SafeFetchResult) {
  return vi.fn(async (url: string, _o: { headers?: Record<string, string> }) =>
    fn(url),
  );
}

beforeEach(() => {
  enqueued.length = 0;
});

describe('ingestFeed', () => {
  it('tries the default representation once for an unacceptable media type', async () => {
    const m = memDb();
    const fetcher = fetcherOf(() => ok(rss([])));
    fetcher.mockResolvedValueOnce({ ...ok(''), status: 406 });
    await ingestFeed(m.db, site, NOW, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]![1].headers?.accept).toBe('*/*');
  });
  it('sends If-None-Match and If-Modified-Since and stops on 304', async () => {
    const m = memDb();
    m.seedFeed({
      _id: 'example',
      feedUrl: FEED_URL,
      etag: '"abc"',
      lastModified: 'Sun, 13 Dec 2026 10:00:00 GMT',
      nextCheckAt: NOW - 1,
      lastOkAt: NOW - HOUR,
      failingSince: null,
      lastError: null,
      lastItemAt: NOW - HOUR,
      dayKey: '2026-12-14',
      dayCount: 3,
      postsPerDay: 0.1,
    });
    const fetcher = fetcherOf(() => ({
      status: 304,
      url: FEED_URL,
      headers: new Headers(),
      bytes: new Uint8Array(),
    }));
    const r = await ingestFeed(m.db, site, NOW, fetcher);
    expect(fetcher.mock.calls[0]![1].headers).toMatchObject({
      'if-none-match': '"abc"',
      'if-modified-since': 'Sun, 13 Dec 2026 10:00:00 GMT',
    });
    expect(r).toEqual({ status: 'not-modified', saved: 0 });
    expect(m.stories()).toEqual([]);
    // Quiet feed keeps its estimate: next check in 6 h.
    expect(m.feed('example')!['nextCheckAt']).toBe(NOW + 6 * HOUR);
    expect(m.feed('example')!['etag']).toBe('"abc"');
  });

  it('stores the validators from a 200', async () => {
    const m = memDb();
    const fetcher = fetcherOf(() =>
      ok(rss([rssItem(1)]), {
        'etag': '"v2"',
        'last-modified': 'Mon, 14 Dec 2026 11:00:00 GMT',
      }),
    );
    const r = await ingestFeed(m.db, site, NOW, fetcher);
    expect(r).toEqual({ status: 'ok', saved: 1 });
    expect(fetcher.mock.calls[0]![1].headers).not.toHaveProperty(
      'if-none-match',
    );
    expect(m.feed('example')).toMatchObject({
      etag: '"v2"',
      lastModified: 'Mon, 14 Dec 2026 11:00:00 GMT',
      lastOkAt: NOW,
      lastItemAt: NOW - HOUR,
    });
  });

  it('stores the first-seen time for undated items', async () => {
    const m = memDb();
    await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok(rss([rssItem(1, { date: null })]))),
    );
    expect(m.stories()[0]).toMatchObject({
      publishedAt: NOW,
      firstSeenAt: NOW,
      siteId: 'example',
      url: 'https://example.com/p/1',
      title: 'Post 1',
    });
  });

  it('a pruned undated story never comes back as unread', async () => {
    const m = memDb();
    const feed = fetcherOf(() =>
      ok(rss([rssItem(1, { date: null }), rssItem(2)])),
    );
    await ingestFeed(m.db, site, NOW, feed);
    expect(m.stories()).toHaveLength(2);
    // 31 days on, the clean-up has deleted both; the feed still lists them.
    m.pruneStories();
    const later = NOW + 31 * 24 * HOUR;
    const r = await ingestFeed(m.db, site, later, feed);
    expect(r.saved).toBe(0);
    expect(m.stories()).toHaveLength(0);
  });

  it('the first import of an undated feed takes only the newest three', async () => {
    const m = memDb();
    const list = Array.from({ length: 12 }, (_, i) =>
      rssItem(i, { date: null }),
    );
    const first = await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok(rss(list))),
    );
    expect(first.saved).toBe(3);
    expect(m.stories().map((s) => s['title'])).toEqual([
      'Post 0',
      'Post 1',
      'Post 2',
    ]);
    // The backlog stays out; an item new to the feed is taken.
    const next = await ingestFeed(
      m.db,
      site,
      NOW + HOUR,
      fetcherOf(() => ok(rss([rssItem(99, { date: null }), ...list]))),
    );
    expect(next.saved).toBe(1);
    expect(m.stories().map((s) => s['title'])).toContain('Post 99');
  });

  it('marks feedFullText when the feed text has 150+ words', async () => {
    const m = memDb();
    const long = Array.from({ length: 160 }, (_, i) => `word${i}`).join(' ');
    await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() =>
        ok(rss([rssItem(1, { body: long }), rssItem(2, { body: 'Short.' })])),
      ),
    );
    const byTitle = new Map(m.stories().map((s) => [s['title'], s]));
    expect(byTitle.get('Post 1')).toMatchObject({
      feedFullText: true,
    });
    expect(byTitle.get('Post 2')).toMatchObject({
      feedFullText: false,
    });
  });

  it('sets imageState todo when the item has a picture, none otherwise', async () => {
    const m = memDb();
    await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() =>
        ok(
          rss([
            rssItem(1, { img: 'https://cdn.example.com/a.jpg' }),
            rssItem(2),
          ]),
        ),
      ),
    );
    const byTitle = new Map(m.stories().map((s) => [s['title'], s]));
    expect(byTitle.get('Post 1')).toMatchObject({
      imageState: 'todo',
      imageSrc: 'https://cdn.example.com/a.jpg',
      imageKey: null,
    });
    expect(byTitle.get('Post 2')).toMatchObject({
      imageState: 'none',
      imageSrc: null,
    });
  });

  it('does not rewrite stories it already has', async () => {
    const m = memDb();
    const fetcher = fetcherOf(() => ok(rss([rssItem(1), rssItem(2)])));
    expect((await ingestFeed(m.db, site, NOW, fetcher)).saved).toBe(2);
    expect((await ingestFeed(m.db, site, NOW + HOUR, fetcher)).saved).toBe(0);
    expect(m.stories()).toHaveLength(2);
  });

  it.each([
    [429, '14400', 4],
    [503, new Date(NOW + 3 * HOUR).toUTCString(), 3],
    [404, 'invalid', 6],
    [403, '', 6],
  ] as const)(
    'backs off HTTP %i and respects Retry-After',
    async (status, hint, hours) => {
      const m = memDb();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetcher = fetcherOf(() => ({
        ...ok(''),
        status,
        headers: new Headers({ 'retry-after': hint }),
      }));
      await ingestFeed(m.db, site, NOW, fetcher);
      expect(m.feed('example')!['nextCheckAt']).toBe(NOW + hours * HOUR);
      warn.mockRestore();
    },
  );

  it('records failingSince on the first failure and clears it on success', async () => {
    const m = memDb();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = fetcherOf(() => {
      throw new Error('connect ECONNREFUSED');
    });
    const r1 = await ingestFeed(m.db, site, NOW, failing);
    expect(r1.status).toBe('failed');
    expect(r1.error).toContain('ECONNREFUSED');
    expect(m.feed('example')).toMatchObject({
      failingSince: NOW,
      nextCheckAt: NOW + HOUR,
    });
    expect(String(m.feed('example')!['lastError'])).toContain('ECONNREFUSED');

    const r2 = await ingestFeed(
      m.db,
      site,
      NOW + HOUR,
      fetcherOf(() => ({ ...ok(''), status: 500 })),
    );
    expect(r2).toMatchObject({ status: 'failed', error: 'HTTP 500' });
    expect(m.feed('example')!['failingSince']).toBe(NOW);

    await ingestFeed(
      m.db,
      site,
      NOW + 2 * HOUR,
      fetcherOf(() => ok(rss([]))),
    );
    expect(m.feed('example')).toMatchObject({
      failingSince: null,
      lastError: null,
    });
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      '[reader] feed example failed',
    );
    warn.mockRestore();
  });

  it('fails a page that is not a feed', async () => {
    const m = memDb();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok('<html><body>hi</body></html>')),
    );
    expect(r.status).toBe('failed');
    expect(r.error).toContain('Not a feed');
    vi.restoreAllMocks();
  });

  it('resets dayCount when the UTC day changes', async () => {
    const m = memDb();
    m.seedFeed({
      _id: 'example',
      feedUrl: FEED_URL,
      etag: null,
      lastModified: null,
      nextCheckAt: NOW - 1,
      lastOkAt: null,
      failingSince: null,
      lastError: null,
      lastItemAt: null,
      dayKey: '2026-12-13',
      dayCount: 25,
      postsPerDay: 0,
    });
    const r = await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok(rss([rssItem(1), rssItem(2)]))),
    );
    expect(r.saved).toBe(2);
    expect(m.feed('example')).toMatchObject({
      dayKey: '2026-12-14',
      dayCount: 2,
    });
  });

  it('stops at the daily limit within the same UTC day', async () => {
    const m = memDb();
    m.seedFeed({
      _id: 'example',
      feedUrl: FEED_URL,
      etag: null,
      lastModified: null,
      nextCheckAt: NOW - 1,
      lastOkAt: null,
      failingSince: null,
      lastError: null,
      lastItemAt: null,
      dayKey: '2026-12-14',
      dayCount: 24,
      postsPerDay: 0,
    });
    const r = await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok(rss([rssItem(1), rssItem(2)]))),
    );
    expect(r.saved).toBe(1);
    expect(m.feed('example')!['dayCount']).toBe(25);
  });

  it('stores a link another site already saved, and skips one this site has', async () => {
    const m = memDb();
    await ingestFeed(
      m.db,
      { id: 'other', feedUrl: 'https://other.example/feed' },
      NOW,
      fetcherOf(() => ok(rss([rssItem(1)]))),
    );
    const r = await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => ok(rss([rssItem(1), rssItem(2)]))),
    );
    expect(r.saved).toBe(2);
    const shared = m
      .stories()
      .filter((s) => s['url'] === 'https://example.com/p/1');
    expect(shared.map((s) => s['siteId']).sort()).toEqual(['example', 'other']);

    // The same link republished on this site under a new guid is skipped.
    const again = await ingestFeed(
      m.db,
      site,
      NOW + HOUR,
      fetcherOf(() =>
        ok(rss([rssItem(1).replace('<guid>g1</guid>', '<guid>g1-new</guid>')])),
      ),
    );
    expect(again.saved).toBe(0);
  });

  it('checks a busy feed again in an hour', async () => {
    const m = memDb();
    await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() =>
        ok(rss(Array.from({ length: 20 }, (_, i) => rssItem(i)))),
      ),
    );
    expect(m.feed('example')!['nextCheckAt']).toBe(NOW + HOUR);
  });

  it('leases the site before fetching so the hourly tick skips a running check', async () => {
    const m = memDb();
    let seenDuringFetch: unknown;
    await ingestFeed(
      m.db,
      site,
      NOW,
      fetcherOf(() => {
        seenDuringFetch = m.feed('example')?.['nextCheckAt'];
        return ok(rss([rssItem(1)]));
      }),
    );
    expect(seenDuringFetch).toBe(NOW + 20 * 60_000);
  });

  it('keeps the day count when two checks of one site overlap', async () => {
    const m = memDb();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const xml = rss([rssItem(1), rssItem(2), rssItem(3)]);
    // First run: reads the row, then waits inside the fetch.
    const first = ingestFeed(
      m.db,
      site,
      NOW,
      vi.fn(async () => {
        await gate;
        return ok(xml);
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    // Second run (a queue retry or the next tick) runs to completion meanwhile.
    const second = await ingestFeed(
      m.db,
      site,
      NOW + 1000,
      fetcherOf(() => ok(xml)),
    );
    expect(second.saved).toBe(3);
    release();
    expect((await first).saved).toBe(0);
    expect(m.stories()).toHaveLength(3);
    expect(m.feed('example')!['dayCount']).toBeGreaterThanOrEqual(3);
  });
});

describe('reader workers', () => {
  const [a, b, c] = FEED_SITES;

  it('a broken feed does not stop the batch', async () => {
    const m = memDb({ failGetDocFor: b!.id });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetcher = fetcherOf((url) =>
      ok(rss([rssItem(url === a!.feedUrl ? 1 : 2)])),
    );
    const workers = createReaderWorkers(() => m.db, {
      fetcher,
      now: () => NOW,
    });
    await workers.readerFeedBatch({ siteIds: [a!.id, b!.id, c!.id] });
    const sites = new Set(m.stories().map((s) => s['siteId']));
    expect(sites).toEqual(new Set([a!.id, c!.id]));
    expect(err.mock.calls.map((x) => String(x[0])).join('\n')).toContain(
      `boom for ${b!.id}`,
    );
    err.mockRestore();
  });

  it('readerHourly starts one chain over every due built-in site, 10 to a batch', async () => {
    const m = memDb();
    m.seedFeed({
      _id: a!.id,
      feedUrl: a!.feedUrl,
      etag: null,
      lastModified: null,
      nextCheckAt: NOW + HOUR,
      lastOkAt: NOW,
      failingSince: null,
      lastError: null,
      lastItemAt: null,
      dayKey: '2026-12-14',
      dayCount: 0,
      postsPerDay: 0,
    });
    const workers = createReaderWorkers(() => m.db, { now: () => NOW });
    await workers.readerHourly();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.name).toBe('readerFeedBatch');
    const { siteIds, rest } = enqueued[0]!.input as {
      siteIds: string[];
      rest: string[];
    };
    expect(siteIds).toHaveLength(10);
    const ids = [...siteIds, ...rest];
    expect(ids).toHaveLength(FEED_SITES.length - 1);
    expect(ids).not.toContain(a!.id);
  });

  it('a prepare job queued during the hour waits for one feed batch, not the whole hour', async () => {
    const m = memDb();
    const workers = createReaderWorkers(() => m.db, {
      fetcher: fetcherOf(() => ok(rss([]))),
      now: () => NOW,
    });
    await workers.readerHourly();
    // Drain the queue in order, as one consumer would. A reader asks for
    // stories while the first feed batch runs.
    const order: string[] = [];
    const checked: string[] = [];
    let first = true;
    while (enqueued.length > 0) {
      const job = enqueued.shift()!;
      order.push(job.name);
      if (job.name !== 'readerFeedBatch') continue;
      const input = job.input as { siteIds: string[]; rest: string[] };
      checked.push(...input.siteIds);
      if (first) {
        enqueued.push({
          name: 'readerPrepareStories',
          input: { storyIds: ['x'] },
        });
        first = false;
      }
      await workers.readerFeedBatch(input);
    }
    expect(order.slice(0, 3)).toEqual([
      'readerFeedBatch',
      'readerPrepareStories',
      'readerFeedBatch',
    ]);
    expect(new Set(checked)).toEqual(new Set(FEED_SITES.map((s) => s.id)));
    expect(order.filter((n) => n === 'readerFeedBatch')).toHaveLength(
      Math.ceil(FEED_SITES.length / 10),
    );
  });

  it('a check that ran 30 s after the cron is due again at the next tick', async () => {
    const m = memDb();
    const fetcher = fetcherOf(() =>
      ok(rss(Array.from({ length: 20 }, (_, i) => rssItem(i)))),
    );
    let clock = NOW + 30_000;
    const workers = createReaderWorkers(() => m.db, {
      fetcher,
      now: () => clock,
    });
    await workers.readerFeedBatch({ siteIds: [a!.id] });
    expect(m.feed(a!.id)!['nextCheckAt']).toBe(NOW + 30_000 + HOUR);
    clock = NOW + HOUR;
    await workers.readerHourly();
    const ids = enqueued.flatMap((e) => {
      if (e.name !== 'readerFeedBatch') return [];
      const input = e.input as { siteIds: string[]; rest?: string[] };
      return [...input.siteIds, ...(input.rest ?? [])];
    });
    expect(ids).toContain(a!.id);
  });
});
