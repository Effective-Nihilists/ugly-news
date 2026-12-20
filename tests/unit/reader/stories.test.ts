import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import { runClusterPass } from '../../../server/reader/clusterPass';
import { ingestFeed } from '../../../server/reader/ingest';
import { readerMark, readerSave } from '../../../server/reader/marks';
import { UNREAD_COUNT_CAP } from '../../../shared/reader/marks';
import {
  readerMarkAllRead,
  readerStories,
  readerStory,
  topicFor,
  type StoriesDeps,
} from '../../../server/reader/stories';
import { catalog } from '../../../shared/reader/catalog';
import { encodeVec, VEC_DIMS } from '../../../server/reader/cluster';
import { dayId, loadTaste, saveTaste } from '../../../server/reader/engage';
import {
  COLD_START_POSITIVES,
  emptyTaste,
  foldEvent,
} from '../../../server/reader/taste';

// The listing is raw SQL, so these tests run it against a real SQLite with the
// framework's own table layout: the TypedDB below writes through the same
// SqliteExec the listing reads from (node:sqlite, as ingest-local does).

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const USER = 'user-1';

let deps: StoriesDeps;
let db: ReaderDb;

function words(n: number): string {
  return `<p>${Array.from({ length: n }, (_, i) => `word${i}`).join(' ')}</p>`;
}

function story(
  siteId: string,
  n: number,
  extra: Partial<ReaderStory> = {},
): ReaderStory {
  return {
    _id: `${siteId}_${n}`,
    siteId,
    guidHash: `g${n}`,
    urlHash: `${siteId}-u${n}`,
    url: `https://${siteId}.example/${n}`,
    title: `${siteId} story ${n}`,
    author: null,
    publishedAt: NOW - n * HOUR,
    firstSeenAt: NOW - n * HOUR,
    feedHtml: words(30),
    feedFullText: false,
    imageSrc: null,
    imageKey: null,
    imageW: null,
    imageH: null,
    imageState: 'none',
    prepareAt: null,
    // Filed by the clustering pass as its own group (see the grouping tests).
    clusterId: `${siteId}_${n}`,
    ...dbDefaults(),
    ...extra,
  };
}

async function put(...stories: ReaderStory[]): Promise<void> {
  for (const s of stories) await db.setDoc(collections.readerStory, s);
}

async function subscribe(
  groups: string[],
  extra: {
    mySites?: string[];
    siteOff?: string[];
    siteSince?: Record<string, number>;
    groupStories?: boolean;
    rankFeed?: boolean;
    batchSize?: 20 | 30 | 50;
  } = {},
): Promise<void> {
  await db.setDoc(collections.readerPrefs, {
    _id: USER,
    userId: USER,
    groups,
    siteOn: [],
    siteOff: extra.siteOff ?? [],
    mySites: extra.mySites ?? [],
    onboarded: true,
    ...(extra.siteSince ? { siteSince: extra.siteSince } : {}),
    ...(extra.groupStories === undefined
      ? {}
      : { groupStories: extra.groupStories }),
    // The order tests here are about the newest-first list; the ranked list
    // has its own tests below.
    rankFeed: extra.rankFeed ?? false,
    ...(extra.batchSize ? { batchSize: extra.batchSize } : {}),
    ...dbDefaults(),
  });
}

const ids = (r: { stories: { id: string }[] }): string[] =>
  r.stories.map((s) => s.id);

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  const sql: SqliteExec = {
    all: <T>(q: string, params: readonly unknown[] = []) =>
      Promise.resolve(file.prepare(q).all(...params) as T[]),
    run: (q: string, params: readonly unknown[] = []) => {
      file.prepare(q).run(...params);
      return Promise.resolve();
    },
  };
  createAdapter().sqlite = sql;
  db = createTypedDB(collections);
  deps = {
    db,
    sql,
    imageUrl: (key) => `https://cdn.test/${key}`,
    now: NOW,
  };
});

describe('readerStories', () => {
  it('a fresh database with no story table yet lists nothing', async () => {
    await subscribe(['tech']);
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(r).toEqual({
      stories: [],
      nextCursor: null,
      unreadCount: 0,
      ranked: false,
      more: false,
    });
  });

  it('lists newest first across the active sites only', async () => {
    await subscribe(['tech', 'comics']);
    await put(
      story('the-verge', 3),
      story('xkcd', 1),
      story('bbc-world', 0), // world is not subscribed
      story('techcrunch', 2),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['xkcd_1', 'techcrunch_2', 'the-verge_3']);
    expect(r.unreadCount).toBe(3);
    expect(r.nextCursor).toBeNull();
    const xkcd = r.stories[0]!;
    expect(xkcd.siteName).toBe('xkcd');
    expect(xkcd.read).toBe(false);
    expect(xkcd.saved).toBe(false);
  });

  it('a site turned off is left out even though its group is subscribed', async () => {
    await subscribe(['tech'], { siteOff: ['techcrunch'] });
    await put(story('the-verge', 1), story('techcrunch', 2));
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['the-verge_1']);
  });

  it('filters to the chosen groups', async () => {
    await subscribe(['tech', 'comics'], { mySites: ['u_abc'] });
    await db.setDoc(collections.readerUserSite, {
      _id: 'u_abc',
      feedUrl: 'https://mine.example/feed',
      siteUrl: 'https://mine.example',
      name: 'My Blog',
      ...dbDefaults(),
    });
    await put(
      story('the-verge', 1),
      story('xkcd', 2),
      story('u_abc', 3),
      story('bbc-world', 4),
    );
    const comics = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: ['comics'],
    });
    expect(ids(comics)).toEqual(['xkcd_2']);
    const mine = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: ['my-sites'],
    });
    expect(ids(mine)).toEqual(['u_abc_3']);
    expect(mine.stories[0]!.siteName).toBe('My Blog');
    // A group the user does not follow narrows to nothing for a signed-in user.
    const world = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: ['world'],
    });
    expect(ids(world)).toEqual([]);
  });

  it('unread excludes ids the merged marks say are read; read lists them', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1),
      story('the-verge', 2),
      story('the-verge', 3),
    );
    await readerMark(
      db,
      USER,
      [
        { s: 'the-verge_1', r: true, at: NOW - 10 },
        { s: 'the-verge_2', r: true, at: NOW - 10 },
      ],
      NOW - 10,
    );
    // A later unread on another device wins for story 2.
    await readerMark(
      db,
      USER,
      [{ s: 'the-verge_2', r: false, at: NOW - 5 }],
      NOW - 5,
    );

    const unread = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(unread)).toEqual(['the-verge_2', 'the-verge_3']);
    expect(unread.unreadCount).toBe(2);

    const read = await readerStories(deps, USER, {
      filter: 'read',
      groupIds: [],
    });
    expect(ids(read)).toEqual(['the-verge_1']);
    expect(read.stories[0]!.read).toBe(true);
    // The count is the same whatever the filter.
    expect(read.unreadCount).toBe(2);
  });

  it('unread leaves out stories first seen over 30 days ago', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1),
      story('the-verge', 2, {
        publishedAt: NOW - 31 * DAY,
        firstSeenAt: NOW - 31 * DAY,
      }),
      // Seen today but published before the window: also out (the
      // publishedAt bound is what lets the index range apply).
      story('the-verge', 3, {
        publishedAt: NOW - 40 * DAY,
        firstSeenAt: NOW - HOUR,
      }),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['the-verge_1']);
    expect(r.unreadCount).toBe(1);
  });

  it('saved lists saved stories from any site, newest published first', async () => {
    await subscribe(['tech']);
    await put(story('the-verge', 1), story('bbc-world', 2), story('xkcd', 3));
    await readerSave(db, USER, 'xkcd_3', true, NOW);
    await readerSave(db, USER, 'bbc-world_2', true, NOW);
    const r = await readerStories(deps, USER, {
      filter: 'saved',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['bbc-world_2', 'xkcd_3']);
    expect(r.stories.every((s) => s.saved)).toBe(true);
    expect(r.unreadCount).toBe(1);
  });

  it('the same url from two feeds appears once', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1, { urlHash: 'same' }),
      story('techcrunch', 2, { urlHash: 'same' }),
      story('techcrunch', 3),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    // The copy seen first is kept; the later one is hidden.
    expect(ids(r)).toEqual(['techcrunch_2', 'techcrunch_3']);
    expect(r.unreadCount).toBe(2);
  });

  it('a copy on a site the user does not follow does not hide theirs', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1, { urlHash: 'same' }),
      story('bbc-world', 2, { urlHash: 'same' }),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['the-verge_1']);
  });

  it('a link imported first by a site the reader does not follow still reaches them', async () => {
    // bbc-world imports the link first; the-verge's own copy must still be
    // stored, and a reader of the-verge alone must see it.
    const link = 'https://shared.example/story';
    const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>Shared</title><link>${link}</link><guid>shared-1</guid><pubDate>${new Date(NOW - HOUR).toUTCString()}</pubDate><description>Short.</description></item></channel></rss>`;
    const fetcher = async (url: string) => ({
      status: 200,
      url,
      headers: new Headers({ 'content-type': 'application/rss+xml' }),
      bytes: new TextEncoder().encode(feed),
    });
    for (const id of ['bbc-world', 'the-verge']) {
      const r = await ingestFeed(
        db,
        { id, feedUrl: `https://${id}.example/feed` },
        NOW,
        fetcher,
      );
      expect(r.saved).toBe(1);
    }
    await subscribe(['tech']);
    // Fresh imports wait for the clustering pass before they are listed.
    const before = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(before.stories).toEqual([]);
    await runClusterPass({
      db,
      sql: deps.sql,
      now: NOW,
      embed: () => Promise.reject(new Error('too short to embed')),
    });
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(r.stories.map((s) => s.siteId)).toEqual(['the-verge']);
  });

  it('pages with a stable cursor and no repeats', async () => {
    await subscribe(['tech']);
    const all: ReaderStory[] = [];
    for (let i = 0; i < 25; i++)
      // Pairs share a publish time so the id breaks the tie.
      all.push(
        story(i % 2 ? 'the-verge' : 'techcrunch', i, {
          publishedAt: NOW - Math.floor(i / 2) * HOUR,
        }),
      );
    await put(...all);
    const seen: string[] = [];
    let cursor: { publishedAt: number; id: string } | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const r = await readerStories(deps, USER, {
        filter: 'unread',
        groupIds: [],
        limit: 10,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...ids(r));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
      // A story that arrives mid-way is newer than the cursor and so is not repeated.
      if (pages === 0)
        await put(story('the-verge', 100, { publishedAt: NOW + HOUR }));
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    const order = all
      .slice()
      .sort((a, b) => b.publishedAt - a.publishedAt || (a._id < b._id ? 1 : -1))
      .map((s) => s._id);
    expect(seen).toEqual(order);
  });

  it('signed out: needs groups, lists every site in them, counts all as unread', async () => {
    await put(story('the-verge', 1), story('xkcd', 2), story('bbc-world', 3));
    const none = await readerStories(deps, null, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(none)).toEqual([]);
    const tech = await readerStories(deps, null, {
      filter: 'unread',
      groupIds: ['tech', 'world', 'my-sites'],
    });
    expect(ids(tech)).toEqual(['the-verge_1', 'bbc-world_3']);
    expect(tech.unreadCount).toBe(2);
    for (const filter of ['read', 'saved'] as const) {
      const r = await readerStories(deps, null, { filter, groupIds: ['tech'] });
      expect(ids(r)).toEqual([]);
      expect(r.unreadCount).toBe(1);
    }
  });

  it('builds the card: snippet, picture, layout and site name', async () => {
    await subscribe(['tech', 'comics']);
    const long = `<p>${'lorem ipsum '.repeat(60)}</p>`;
    await put(
      story('the-verge', 1, {
        feedHtml: long,
        imageSrc: 'https://img.example/a.jpg',
        imageKey: 'reader/img/the-verge_1.webp',
        imageW: 800,
        imageH: 600,
        imageState: 'ready',
      }),
      story('xkcd', 2, {
        feedHtml: '<p>A comic</p>',
        imageSrc: 'https://imgs.xkcd.com/x.png',
        imageState: 'todo',
      }),
      story('techcrunch', 3, {
        imageSrc: 'https://img.example/b.jpg',
        imageState: 'failed',
      }),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    const [verge, xkcd, tc] = r.stories;
    expect(verge!.snippet.length).toBeLessThanOrEqual(280);
    expect(verge!.snippet.endsWith('…')).toBe(true);
    expect(verge!.snippet).not.toMatch(/lor…$|ip…$/);
    expect(verge!.image).toEqual({
      src: 'https://cdn.test/reader/img/the-verge_1.webp',
      w: 800,
      h: 600,
    });
    expect(verge!.imageState).toBe('ready');
    expect(verge!.layout).toBe('news');
    expect(verge!.siteName).toBe('The Verge');

    expect(xkcd!.image).toEqual({
      src: 'https://imgs.xkcd.com/x.png',
      w: null,
      h: null,
    });
    expect(xkcd!.imageState).toBe('pending');
    expect(xkcd!.layout).toBe('comic');
    expect(xkcd!.snippet).toBe('A comic');

    expect(tc!.image).toBeNull();
    expect(tc!.imageState).toBe('failed');
    expect(tc!.layout).toBe('news');
  });

  it('a story from an unknown site falls back to the host as its name', async () => {
    await subscribe([], { mySites: ['u_gone'] });
    await put(story('u_gone', 1, { url: 'https://www.gone.example/post' }));
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(r.stories[0]!.siteName).toBe('gone.example');
  });
});

describe('mark all read', () => {
  // Owner, 2026-12-15: the menu's "Mark all read".
  it('marks every unread story read, and one marked unread later comes back', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1),
      story('the-verge', 2),
      story('techcrunch', 3),
    );
    const r = await readerMarkAllRead(deps, USER, { groupIds: [] });
    expect(r.marked).toBe(3);
    let unread = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(unread)).toEqual([]);
    expect(unread.unreadCount).toBe(0);
    const read = await readerStories(deps, USER, {
      filter: 'read',
      groupIds: [],
    });
    expect(read.stories.every((c) => c.read)).toBe(true);
    expect(read.stories).toHaveLength(3);

    await readerMark(
      db,
      USER,
      [{ s: 'the-verge_2', r: false, at: NOW + 5 }],
      NOW + 5,
    );
    unread = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(unread)).toEqual(['the-verge_2']);
  });

  it('marks only the groups picked, and nothing when nothing is unread', async () => {
    await subscribe(['tech', 'comics']);
    await put(story('the-verge', 1), story('xkcd', 2));
    const r = await readerMarkAllRead(deps, USER, { groupIds: ['tech'] });
    expect(r.marked).toBe(1);
    const unread = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(unread)).toEqual(['xkcd_2']);
    expect(
      (await readerMarkAllRead(deps, USER, { groupIds: ['tech'] })).marked,
    ).toBe(0);
  });
});

describe('a newly followed source', () => {
  // Owner, 2026-12-15: only its last 24 hours, not the whole unread window.
  it('shows only stories since its start time, and counts only those', async () => {
    await subscribe(['tech'], { siteSince: { 'the-verge': NOW - DAY } });
    await put(
      story('the-verge', 2),
      story('the-verge', 30),
      story('the-verge', 72),
      // No start time: its whole unread window shows.
      story('techcrunch', 72),
    );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['the-verge_2', 'techcrunch_72']);
    expect(r.unreadCount).toBe(2);
  });
});

describe('unread count cap', () => {
  it(`counts at most UNREAD_COUNT_CAP (${UNREAD_COUNT_CAP}) unread stories`, async () => {
    await subscribe(['tech']);
    const n = UNREAD_COUNT_CAP + 5;
    for (let i = 0; i < n; i++)
      await put(
        story(i % 2 ? 'the-verge' : 'techcrunch', i, {
          publishedAt: NOW - i * 60_000,
          firstSeenAt: NOW - i * 60_000,
        }),
      );
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(r.unreadCount).toBe(UNREAD_COUNT_CAP);
    expect(r.stories).toHaveLength(40);
    // Under the cap the count is exact.
    await readerMark(
      db,
      USER,
      Array.from({ length: 10 }, (_, i) => ({
        s: `${i % 2 ? 'the-verge' : 'techcrunch'}_${i}`,
        r: true,
        at: NOW,
      })),
      NOW,
    );
    const after = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(after.unreadCount).toBe(n - 10);
  });
});

describe('readerStory', () => {
  it('returns null for an unknown id', async () => {
    expect(await readerStory(deps, USER, 'nope')).toBeNull();
  });

  it('shows the feed text, signed in or out', async () => {
    await put(story('the-verge', 1));
    for (const who of [null, USER]) {
      const out = await readerStory(deps, who, 'the-verge_1');
      expect(out!.html).toBe(story('the-verge', 1).feedHtml);
      expect(out!.previewOnly).toBe(true);
    }
    const out = await readerStory(deps, null, 'the-verge_1');
    expect(out!.read).toBe(false);
    expect(out!.saved).toBe(false);
  });

  it('a full feed post is not a preview', async () => {
    await put(
      story('the-verge', 1, { feedFullText: true, feedHtml: words(200) }),
    );
    for (const who of [null, USER]) {
      const out = await readerStory(deps, who, 'the-verge_1');
      expect(out!.previewOnly).toBe(false);
    }
  });

  it('carries the reader own read and saved state', async () => {
    await put(story('the-verge', 1));
    await readerMark(db, USER, [{ s: 'the-verge_1', r: true, at: NOW }], NOW);
    await readerSave(db, USER, 'the-verge_1', true, NOW);
    const out = await readerStory(deps, USER, 'the-verge_1');
    expect(out!.read).toBe(true);
    expect(out!.saved).toBe(true);
  });
});

describe('grouped stories', () => {
  // One event from four tech sites, first seen in this order. A fifth story
  // stands alone.
  const event = (): ReaderStory[] => [
    story('the-verge', 5, { clusterId: 'the-verge_5' }),
    story('techcrunch', 4, { clusterId: 'the-verge_5' }),
    story('ars-technica', 3, { clusterId: 'the-verge_5' }),
    story('engadget', 2, { clusterId: 'the-verge_5' }),
    story('wired', 1),
  ];
  const unread = () =>
    readerStories(deps, USER, { filter: 'unread', groupIds: [] });

  it('shows one card per group, led by its earliest version, with the others on it', async () => {
    await subscribe(['tech']);
    await put(...event());
    const r = await unread();
    expect(ids(r)).toEqual(['wired_1', 'the-verge_5']);
    expect(r.unreadCount).toBe(2);
    const card = r.stories[1]!;
    expect(card.others.map((o) => o.id)).toEqual([
      'techcrunch_4',
      'ars-technica_3',
      'engadget_2',
    ]);
    expect(card.others[0]!.siteName).toBe('TechCrunch');
    expect(r.stories[0]!.others).toEqual([]);
  });

  it('each reader sees the group through the sites they follow', async () => {
    await subscribe(['tech'], { siteOff: ['the-verge', 'techcrunch'] });
    await put(...event());
    const r = await unread();
    const card = r.stories.find((c) => c.id === 'ars-technica_3')!;
    expect(card.others.map((o) => o.id)).toEqual(['engadget_2']);
    expect(ids(r)).not.toContain('the-verge_5');
    expect(ids(r)).not.toContain('engadget_2');

    // Down to one followed member: a plain card.
    await subscribe(['tech'], {
      siteOff: ['the-verge', 'techcrunch', 'ars-technica'],
    });
    const alone = (await unread()).stories.find((c) => c.id === 'engadget_2')!;
    expect(alone.others).toEqual([]);
  });

  it('reading any version folds the whole group out of Unread', async () => {
    await subscribe(['tech']);
    await put(...event());
    // The reader opened a later version from the card's other coverage.
    await readerMark(
      db,
      USER,
      [{ s: 'ars-technica_3', r: true, at: NOW }],
      NOW,
    );
    const r = await unread();
    expect(ids(r)).toEqual(['wired_1']);
    expect(r.unreadCount).toBe(1);
    const read = await readerStories(deps, USER, {
      filter: 'read',
      groupIds: [],
    });
    expect(ids(read)).toEqual(['ars-technica_3']);
    // The Read list shows the version read, with the rest of the group on it.
    expect(read.stories[0]!.others.map((o) => [o.id, o.read])).toEqual([
      ['the-verge_5', false],
      ['techcrunch_4', false],
      ['engadget_2', false],
    ]);
  });

  it('a version arriving after the group was read never shows as new', async () => {
    await subscribe(['tech']);
    await put(story('the-verge', 5, { clusterId: 'the-verge_5' }));
    await readerMark(db, USER, [{ s: 'the-verge_5', r: true, at: NOW }], NOW);
    await put(story('techcrunch', 1, { clusterId: 'the-verge_5' }));
    expect(ids(await unread())).toEqual([]);
  });

  it('stories waiting for the clustering pass are held back for two hours at most', async () => {
    await subscribe(['tech']);
    await put(
      story('the-verge', 1, { clusterId: null }),
      story('techcrunch', 3, { clusterId: null }),
      // Imported before grouping existed: no clusterId at all.
      story('wired', 4, { clusterId: undefined }),
    );
    expect(ids(await unread())).toEqual(['techcrunch_3', 'wired_4']);
  });

  it('turned off, every version shows on its own', async () => {
    await subscribe(['tech'], { groupStories: false });
    await put(...event(), story('engadget', 0, { clusterId: null }));
    const r = await unread();
    expect(ids(r)).toEqual([
      'engadget_0',
      'wired_1',
      'engadget_2',
      'ars-technica_3',
      'techcrunch_4',
      'the-verge_5',
    ]);
    expect(r.stories.every((c) => c.others.length === 0)).toBe(true);
  });

  it('mark all read marks the group cards, and the groups stay read', async () => {
    await subscribe(['tech']);
    await put(...event());
    const { marked } = await readerMarkAllRead(deps, USER, { groupIds: [] });
    expect(marked).toBe(2);
    expect(ids(await unread())).toEqual([]);
  });

  it('the opened story carries its other versions for a signed-in reader', async () => {
    await subscribe(['tech']);
    await put(...event());
    const out = await readerStory(deps, USER, 'techcrunch_4');
    expect(out!.others.map((o) => o.id)).toEqual([
      'the-verge_5',
      'ars-technica_3',
      'engadget_2',
    ]);
    const signedOut = await readerStory(deps, null, 'techcrunch_4');
    expect(signedOut!.others).toEqual([]);
  });

  it('saved stories stay one version each', async () => {
    await subscribe(['tech']);
    await put(...event());
    await readerSave(db, USER, 'techcrunch_4', true, NOW);
    const r = await readerStories(deps, USER, {
      filter: 'saved',
      groupIds: [],
    });
    expect(ids(r)).toEqual(['techcrunch_4']);
    expect(r.stories[0]!.others).toEqual([]);
  });
});

describe('topicFor', () => {
  it('pages a catalog site under its group, a user site under My sites', () => {
    const site = catalog.sites[0]!;
    expect(topicFor(site.id, new Set())).toBe(site.groupIds[0]);
    expect(topicFor(site.id, new Set(site.groupIds))).toBe(site.groupIds[0]);
    expect(topicFor('u_0123456789abcdef', new Set())).toBe('my-sites');
  });
});

describe('the ranked Unread list', () => {
  function axis(i: number): Int8Array {
    const v = new Int8Array(VEC_DIMS);
    v[i] = 127;
    return v;
  }
  async function vec(s: ReaderStory, v: Int8Array): Promise<void> {
    await db.setDoc(collections.readerStoryVec, {
      _id: s._id,
      siteId: s.siteId,
      publishedAt: s.publishedAt,
      clusterId: s.clusterId ?? s._id,
      vec: encodeVec(v),
      template: false,
      ...dbDefaults(),
    });
  }
  const ranked = (extra: { exclude?: string[]; batch?: number } = {}) =>
    readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
      batch: 1,
      ...extra,
    });

  it('a client that does not ask for batches gets the plain list (review I4)', async () => {
    await subscribe(['tech'], { rankFeed: true });
    await put(story('the-verge', 1));
    const r = await readerStories(deps, USER, {
      filter: 'unread',
      groupIds: [],
    });
    expect(r.ranked).toBe(false);
  });

  it('a full batch still offers more when only older stories are left (review I1)', async () => {
    await subscribe(['tech'], { rankFeed: true, batchSize: 20 });
    const sites = [
      'the-verge',
      'techcrunch',
      'ars-technica',
      'engadget',
      'wired',
    ];
    await put(
      ...Array.from({ length: 20 }, (_, i) => story(sites[i % 5]!, i + 1)),
      story('wired', 80),
    );
    const r = await ranked();
    expect(r.stories).toHaveLength(20);
    expect(r.more).toBe(true);
  });

  it('reads full story rows only for the stories it returns (review I2)', async () => {
    await subscribe(['tech'], { rankFeed: true, batchSize: 20 });
    const sites = [
      'the-verge',
      'techcrunch',
      'ars-technica',
      'engadget',
      'wired',
    ];
    await put(
      ...Array.from({ length: 45 }, (_, i) => story(sites[i % 5]!, i + 1)),
    );
    let biggest = 0;
    const inner = deps.sql;
    const spy = {
      ...inner,
      all: async <T>(q: string, p?: readonly unknown[]) => {
        const rows = await inner.all<T>(q, p);
        if (/s\.data AS data/.test(q)) biggest = Math.max(biggest, rows.length);
        return rows;
      },
    };
    const r = await readerStories({ ...deps, sql: spy }, USER, {
      filter: 'unread',
      groupIds: [],
      batch: 1,
    });
    expect(r.stories).toHaveLength(20);
    expect(biggest).toBeLessThanOrEqual(20);
  });

  it('cold start: a story many of your sites carry comes first, with why', async () => {
    await subscribe(['tech'], { rankFeed: true });
    await put(
      story('the-verge', 5, { clusterId: 'the-verge_5' }),
      story('techcrunch', 4, { clusterId: 'the-verge_5' }),
      story('ars-technica', 3, { clusterId: 'the-verge_5' }),
      story('engadget', 2, { clusterId: 'the-verge_5' }),
      story('wired', 1),
    );
    const r = await ranked();
    expect(ids(r)).toEqual(['the-verge_5', 'wired_1']);
    expect(r.stories[0]!.why).toEqual({ kind: 'sites', n: 4 });
    expect(r.ranked).toBe(true);
    expect(r.nextCursor).toBeNull();
    expect(r.more).toBe(false);
  });

  it('a warm taste puts the story near an interest first, paged under it', async () => {
    await subscribe(['tech'], { rankFeed: true });
    let t = emptyTaste();
    for (let k = 0; k < COLD_START_POSITIVES; k++)
      t = foldEvent(
        t,
        {
          storyId: `w${k}`,
          siteId: 'wired',
          title: 'An EV story',
          vec: axis(0),
          kind: 'open',
        },
        NOW,
      );
    await saveTaste(db, USER, t);
    const far = story('the-verge', 1);
    const near = story('techcrunch', 2);
    await put(far, near);
    await vec(far, axis(9));
    await vec(near, axis(0));
    const r = await ranked();
    expect(ids(r)).toEqual(['techcrunch_2', 'the-verge_1']);
    expect(r.stories[0]!.topic).toBe('i0');
    expect(r.stories[0]!.why).toEqual({
      kind: 'interest',
      title: 'An EV story',
    });
  });

  it('serves batchSize stories, then the next batch without repeats', async () => {
    await subscribe(['tech'], { rankFeed: true, batchSize: 20 });
    const sites = [
      'the-verge',
      'techcrunch',
      'ars-technica',
      'engadget',
      'wired',
    ];
    await put(
      ...Array.from({ length: 25 }, (_, i) => story(sites[i % 5]!, i + 1)),
    );
    const first = await ranked();
    expect(first.stories).toHaveLength(20);
    expect(first.more).toBe(true);
    const second = await ranked({ exclude: ids(first), batch: 2 });
    expect(second.stories).toHaveLength(5);
    expect(ids(second).some((id) => ids(first).includes(id))).toBe(false);
    expect(second.more).toBe(false);
  });

  it('tops a short batch up with older unread stories, newest first', async () => {
    await subscribe(['tech'], { rankFeed: true, batchSize: 20 });
    await put(
      story('the-verge', 1),
      story('wired', 2),
      story('techcrunch', 74),
      story('engadget', 72),
      story('ars-technica', 73),
    );
    const r = await ranked();
    expect(ids(r).slice(2)).toEqual([
      'engadget_72',
      'ars-technica_73',
      'techcrunch_74',
    ]);
    expect(r.stories[2]!.why).toEqual({ kind: 'older' });
    expect(r.stories[0]!.why).not.toEqual({ kind: 'older' });
  });

  it('counts what it showed without writing the taste row (review I3, I5)', async () => {
    await subscribe(['tech'], { rankFeed: true });
    await put(story('the-verge', 1), story('wired', 2), story('engadget', 70));
    await ranked();
    // The taste row belongs to readerEngage alone, so the two never race.
    expect(await db.getDoc(collections.readerTaste, USER)).toBeNull();
    const t = await loadTaste(db, USER);
    expect(t.sites['wired']).toEqual({ shown: 1, engaged: 0 });
    const day = await db.getDoc(collections.readerEngageDay, dayId(USER, NOW));
    expect(day?.counts).toEqual({ shown_b1: 2, shown_b0: 1 });
  });

  it('rank off, read and signed out keep the plain list', async () => {
    await subscribe(['tech'], { rankFeed: false });
    await put(story('the-verge', 1));
    expect((await ranked()).ranked).toBe(false);
    await subscribe(['tech'], { rankFeed: true });
    expect(
      (await readerStories(deps, USER, { filter: 'read', groupIds: [] }))
        .ranked,
    ).toBe(false);
    expect(
      (
        await readerStories(deps, null, {
          filter: 'unread',
          groupIds: ['tech'],
        })
      ).ranked,
    ).toBe(false);
  });
});
