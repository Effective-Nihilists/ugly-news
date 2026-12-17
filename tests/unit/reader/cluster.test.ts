import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAdapter, createTypedDB, type SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { ReaderStory } from '../../../shared/reader/types';
import {
  assignClusters,
  BAR_MAX,
  barRise,
  cleanTitle,
  cosine,
  decodeVec,
  embedInput,
  encodeVec,
  GROUP_SPAN_MS,
  JOIN_MIN,
  norm,
  quantize,
  siteGroups,
  VEC_DIMS,
  type NewStory,
  type WindowStory,
} from '../../../server/reader/cluster';
import {
  PASS_LIMIT,
  runClusterPass,
  VEC_TTL_MS,
} from '../../../server/reader/clusterPass';
import type { ReaderDb } from '../../../server/reader/db';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 16, 12);

/**
 * A unit vector along axis `axis`, tilted by `tilt` toward a private axis
 * (`own`): two vectors on one axis with different own axes have cosine
 * 1 / (1 + tilt²).
 */
function vec(axis: number, own: number, tilt = 0.3): number[] {
  const v = new Array<number>(VEC_DIMS).fill(0);
  v[axis] = 1;
  v[own] = (v[own] ?? 0) + tilt;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}
const q = (axis: number, own: number, tilt = 0.3) =>
  quantize(vec(axis, own, tilt));

function fresh(
  id: string,
  siteId: string,
  v: Int8Array | null,
  publishedAt = NOW,
): NewStory {
  return { id, siteId, publishedAt, vec: v };
}

function win(
  id: string,
  siteId: string,
  v: Int8Array,
  extra: Partial<WindowStory> = {},
): WindowStory {
  return {
    id,
    siteId,
    publishedAt: NOW - HOUR,
    clusterId: id,
    vec: v,
    template: false,
    ...extra,
  };
}

const groupOf = (r: ReturnType<typeof assignClusters>, id: string) =>
  r.assignments.find((a) => a.id === id)!.clusterId;

describe('text to embed', () => {
  it('strips the site branding and label prefixes from the title', () => {
    expect(cleanTitle('Fed holds rates steady | NPR', 'NPR News')).toBe(
      'Fed holds rates steady',
    );
    expect(cleanTitle('Fed holds rates - BBC News', 'BBC World')).toBe(
      'Fed holds rates - BBC News',
    );
    expect(cleanTitle('Fed holds rates - BBC News', 'BBC News')).toBe(
      'Fed holds rates',
    );
    expect(cleanTitle('LIVE: Fed decision day', 'Axios')).toBe(
      'Fed decision day',
    );
    // A dash inside the headline stays.
    expect(cleanTitle('Biden - Trump debate set', 'Axios')).toBe(
      'Biden - Trump debate set',
    );
  });

  it('is the title then the first 60 words, and nothing when too short', () => {
    const text = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
    const input = embedInput('A headline here | Site', 'Site', text)!;
    expect(input.split('\n')[0]).toBe('A headline here');
    expect(input.split('\n')[1]!.split(' ')).toHaveLength(60);
    expect(embedInput('Topsy', 'Site', 'Short.')).toBeNull();
  });

  it('comics and satire never group', () => {
    expect(siteGroups('xkcd')).toBe(false);
    expect(siteGroups('the-onion')).toBe(false);
    expect(siteGroups('the-verge')).toBe(true);
    expect(siteGroups('u_someone')).toBe(true);
  });
});

describe('vectors', () => {
  it('round-trips through int8 base64 and keeps the angle', () => {
    const a = vec(0, 1);
    const b = vec(0, 2);
    const qa = quantize(a);
    const back = decodeVec(encodeVec(qa))!;
    expect([...back]).toEqual([...qa]);
    const exact = a.reduce((s, x, i) => s + x * b[i]!, 0);
    const qb = quantize(b);
    expect(cosine(qa, norm(qa), qb, norm(qb))).toBeCloseTo(exact, 2);
    expect(decodeVec('not base64!')).toBeNull();
    expect(decodeVec(btoa('short'))).toBeNull();
  });
});

describe('assignClusters', () => {
  it('another site with the same event joins its group; a different event does not', () => {
    const r = assignClusters(
      [win('verge_1', 'the-verge', q(0, 100))],
      [],
      [
        fresh('tc_1', 'techcrunch', q(0, 101)),
        fresh('ars_1', 'ars-technica', q(5, 102)),
      ],
    );
    expect(groupOf(r, 'tc_1')).toBe('verge_1');
    expect(groupOf(r, 'ars_1')).toBe('ars_1');
    expect(r.clusters.map((c) => [c.id, c.members])).toEqual([['verge_1', 2]]);
  });

  it('two new versions in one pass meet each other', () => {
    const r = assignClusters(
      [],
      [],
      [
        fresh('b', 'techcrunch', q(0, 101), NOW),
        fresh('a', 'the-verge', q(0, 100), NOW - HOUR),
      ],
    );
    // Oldest first: a starts the group, b joins it.
    expect(groupOf(r, 'a')).toBe('a');
    expect(groupOf(r, 'b')).toBe('a');
  });

  it('a second post from the same site needs a much closer match', () => {
    // Cosine ~0.86: enough across sites, not within one.
    const r = assignClusters(
      [win('verge_1', 'the-verge', q(0, 100, 0.4))],
      [],
      [
        fresh('verge_2', 'the-verge', q(0, 101, 0.4)),
        fresh('tc_1', 'techcrunch', q(0, 102, 0.4), NOW + 1),
      ],
    );
    expect(groupOf(r, 'verge_2')).toBe('verge_2');
    expect(groupOf(r, 'tc_1')).toBe('verge_1');
  });

  it('a repeating title on its own site is a template and stays out', () => {
    const same = q(0, 100, 0.05);
    const r = assignClusters(
      [win('verge_1', 'the-verge', same)],
      [],
      [
        fresh('verge_2', 'the-verge', q(0, 101, 0.05)),
        fresh('tc_1', 'techcrunch', q(0, 102, 0.05), NOW + 1),
      ],
    );
    expect(r.assignments.find((a) => a.id === 'verge_2')).toMatchObject({
      clusterId: 'verge_2',
      template: true,
    });
    // Another site still joins the original, never the template.
    expect(groupOf(r, 'tc_1')).toBe('verge_1');
  });

  it('a group stops taking members 48 hours after its first story', () => {
    const r = assignClusters(
      [
        win('old', 'the-verge', q(0, 100), {
          publishedAt: NOW - GROUP_SPAN_MS - HOUR,
        }),
      ],
      [],
      [fresh('new', 'techcrunch', q(0, 101))],
    );
    expect(groupOf(r, 'new')).toBe('new');
  });

  it('a story close to one member but far from the anchor does not drag the group along', () => {
    // The group is about axis 0; the last member leaned toward axis 1.
    const anchor = q(0, 100, 0.05);
    const r = assignClusters(
      [
        win('a', 'the-verge', q(0, 100, 0.05), { clusterId: 'a' }),
        win('b', 'techcrunch', quantize(vec(0, 1, 1.1)), { clusterId: 'a' }),
      ],
      [{ id: 'a', firstAt: NOW - HOUR, members: 3, anchor }],
      // Close to b (both lean to axis 1) but mostly about axis 1.
      [fresh('c', 'wired', quantize(vec(1, 0, 0.75)))],
    );
    expect(groupOf(r, 'c')).toBe('c');
  });

  it('a story bridging two groups about the same event merges them', () => {
    const r = assignClusters(
      [
        win('a', 'the-verge', q(0, 100, 0.2)),
        win('b', 'techcrunch', q(0, 101, 0.2), { clusterId: 'b' }),
        win('b2', 'wired', q(0, 102, 0.2), { clusterId: 'b' }),
      ],
      [{ id: 'b', firstAt: NOW - HOUR, members: 2, anchor: q(0, 103, 0.1) }],
      [fresh('c', 'engadget', q(0, 104, 0.2))],
    );
    expect(r.merges).toEqual([{ from: 'a', to: 'b' }]);
    expect(groupOf(r, 'c')).toBe('b');
    expect(r.clusters.find((c) => c.id === 'b')!.members).toBe(4);
  });

  it('the bar rises as a group grows, up to a cap', () => {
    expect(barRise(2)).toBe(0);
    expect(barRise(4)).toBe(0);
    expect(barRise(8)).toBeCloseTo(0.03);
    expect(barRise(16)).toBeCloseTo(0.06);
    expect(JOIN_MIN + barRise(1_000_000)).toBeCloseTo(BAR_MAX);
  });

  it('a loose match joins a small group but not a big one', () => {
    // Cosine ~0.72 to the member: above the base bar, below 0.76 at 16 members.
    const join = (members: number) =>
      groupOf(
        assignClusters(
          [win('m', 'the-verge', q(0, 100, 0.62), { clusterId: 'g' })],
          [{ id: 'g', firstAt: NOW - HOUR, members, anchor: q(0, 300, 0) }],
          [fresh('n', 'techcrunch', q(0, 101, 0.62))],
        ),
        'n',
      );
    expect(join(3)).toBe('g');
    expect(join(16)).toBe('n');
  });

  it('a story without a vector is its own group', () => {
    const r = assignClusters([], [], [fresh('x', 'xkcd', null)]);
    expect(r.assignments).toEqual([
      { id: 'x', clusterId: 'x', template: false },
    ]);
  });
});

// ─── The pass, against SQLite ───────────────────────────────────────────────

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): {
      all(...params: unknown[]): unknown[];
      run(...params: unknown[]): unknown;
    };
  };
};

let db: ReaderDb;
let sql: SqliteExec;

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  sql = {
    all: <T>(s: string, params: readonly unknown[] = []) =>
      Promise.resolve(file.prepare(s).all(...params) as T[]),
    run: (s: string, params: readonly unknown[] = []) => {
      file.prepare(s).run(...params);
      return Promise.resolve();
    },
  };
  createAdapter().sqlite = sql;
  db = createTypedDB(collections);
});

function story(
  id: string,
  siteId: string,
  title: string,
  extra: Partial<ReaderStory> = {},
): ReaderStory {
  return {
    _id: id,
    siteId,
    guidHash: id,
    urlHash: id,
    url: `https://${siteId}.example/${id}`,
    title,
    author: null,
    publishedAt: NOW - HOUR,
    firstSeenAt: NOW - HOUR,
    feedHtml: '<p>Some words of feed text about it.</p>',
    feedFullText: false,
    imageSrc: null,
    imageKey: null,
    imageW: null,
    imageH: null,
    imageState: 'none',
    prepareAt: null,
    clusterId: null,
    ...dbDefaults(),
    ...extra,
  };
}

/** Fake embeddings: texts mentioning "Fed" share axis 0, the rest get their own. */
function fakeEmbed(calls: string[][]) {
  let next = 10;
  return (texts: string[]) => {
    calls.push(texts);
    return Promise.resolve(
      texts.map((t) =>
        t.includes('Fed') ? vec(0, next++) : vec(next++, 0, 0),
      ),
    );
  };
}

const clusterIdOf = async (id: string) =>
  (await db.getDoc(collections.readerStory, id))!.clusterId;

describe('runClusterPass', () => {
  it('files new stories, joins the same event, and leaves comics alone', async () => {
    for (const s of [
      story('verge_1', 'the-verge', 'Fed holds interest rates steady again'),
      story('tc_1', 'techcrunch', 'Fed keeps rates unchanged for now', {
        publishedAt: NOW - HOUR / 2,
      }),
      story('wired_1', 'wired', 'A new phone with a very large screen'),
      story('xkcd_1', 'xkcd', 'Fed comic about interest rates today', {
        clusterId: 'xkcd_1',
      }),
    ])
      await db.setDoc(collections.readerStory, s);
    const calls: string[][] = [];
    const r = await runClusterPass({
      db,
      sql,
      now: NOW,
      embed: fakeEmbed(calls),
    });
    expect(r).toMatchObject({ filed: 3, embedded: 3, joined: 1, more: false });
    expect(calls.flat()).toHaveLength(3);
    expect(await clusterIdOf('verge_1')).toBe('verge_1');
    expect(await clusterIdOf('tc_1')).toBe('verge_1');
    expect(await clusterIdOf('wired_1')).toBe('wired_1');
    expect(await clusterIdOf('xkcd_1')).toBe('xkcd_1');
    const group = await db.getDoc(collections.readerCluster, 'verge_1');
    expect(group?.members).toBe(2);
    expect(await db.getDoc(collections.readerStoryVec, 'tc_1')).toMatchObject({
      clusterId: 'verge_1',
      template: false,
    });

    // The next hour: a third site's version joins the stored group.
    await db.setDoc(
      collections.readerStory,
      story('ars_1', 'ars-technica', 'Fed leaves rates where they were', {
        publishedAt: NOW,
      }),
    );
    const again = await runClusterPass({
      db,
      sql,
      now: NOW + HOUR,
      embed: fakeEmbed([]),
    });
    expect(again).toMatchObject({ filed: 1, joined: 1 });
    expect(await clusterIdOf('ars_1')).toBe('verge_1');
    expect(
      (await db.getDoc(collections.readerCluster, 'verge_1'))?.members,
    ).toBe(3);
  });

  it('a failed embedding call leaves the stories waiting for the next pass', async () => {
    await db.setDoc(
      collections.readerStory,
      story('verge_1', 'the-verge', 'Fed holds interest rates steady again'),
    );
    await expect(
      runClusterPass({
        db,
        sql,
        now: NOW,
        embed: () => Promise.reject(new Error('ugly.bot down')),
      }),
    ).rejects.toThrow('ugly.bot down');
    expect(await clusterIdOf('verge_1')).toBeNull();
  });

  it('takes at most PASS_LIMIT stories and says more are waiting', async () => {
    for (let i = 0; i <= PASS_LIMIT; i++)
      await db.setDoc(
        collections.readerStory,
        story(`s_${i}`, 'the-verge', 'x', { feedHtml: '' }),
      );
    const r = await runClusterPass({ db, sql, now: NOW, embed: fakeEmbed([]) });
    expect(r).toMatchObject({ filed: PASS_LIMIT, embedded: 0, more: true });
  });

  it('prunes vectors and groups past 72 hours', async () => {
    const old = NOW - VEC_TTL_MS - HOUR;
    await db.setDoc(collections.readerStoryVec, {
      _id: 'old',
      siteId: 'the-verge',
      publishedAt: old,
      clusterId: 'old',
      vec: encodeVec(q(0, 1)),
      template: false,
      ...dbDefaults(),
    });
    await db.setDoc(collections.readerCluster, {
      _id: 'old',
      firstAt: old,
      members: 2,
      anchor: encodeVec(q(0, 1)),
      ...dbDefaults(),
    });
    await runClusterPass({ db, sql, now: NOW, embed: fakeEmbed([]) });
    expect(await db.getDoc(collections.readerStoryVec, 'old')).toBeNull();
    expect(await db.getDoc(collections.readerCluster, 'old')).toBeNull();
  });
});
