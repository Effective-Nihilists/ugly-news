import { describe, expect, it } from 'vitest';
import { cosine, norm, VEC_DIMS } from '../../../server/reader/cluster';
import {
  COLD_START_POSITIVES,
  EVENT_WEIGHT,
  HALF_LIFE_MS,
  MAX_INTERESTS,
  decayedWeight,
  emptyTaste,
  foldEvent,
  rankBatch,
  type Candidate,
  type EngageKind,
  type Taste,
} from '../../../server/reader/taste';
import { decodeVec } from '../../../server/reader/cluster';

const NOW = Date.UTC(2026, 11, 20, 12);
const HOUR = 3_600_000;

/** A unit-ish int8 vector pointing along dimension `i`, with a little of `j`. */
function axis(i: number, j?: number, mix = 0): Int8Array {
  const v = new Int8Array(VEC_DIMS);
  v[i] = 127;
  if (j !== undefined) v[j] = Math.round(127 * mix);
  return v;
}

function fold(
  t: Taste,
  kind: EngageKind,
  vec: Int8Array | null,
  id = 's',
  siteId: string | null = 'site-a',
  at = NOW,
): Taste {
  return foldEvent(
    t,
    { storyId: id, siteId, title: `title ${id}`, vec, kind },
    at,
  );
}

function cand(
  id: string,
  vec: Int8Array | null,
  extra: Partial<Candidate> = {},
): Candidate {
  return {
    id,
    siteId: 'site-a',
    publishedAt: NOW - HOUR,
    vec,
    groupSize: 1,
    pending: false,
    ...extra,
  };
}

/** A warm taste: COLD_START_POSITIVES opens on stories along axis 0. */
function warm(): Taste {
  let t = emptyTaste();
  for (let k = 0; k < COLD_START_POSITIVES; k++)
    t = fold(t, 'open', axis(0), `w${k}`);
  return t;
}

describe('foldEvent', () => {
  it('a first positive event makes one interest point', () => {
    const t = fold(emptyTaste(), 'save', axis(0), 'a');
    expect(t.interests).toHaveLength(1);
    expect(t.interests[0]!.weight).toBe(EVENT_WEIGHT.save);
    expect(t.interests[0]!.exampleTitle).toBe('title a');
    expect(t.positives).toBe(1);
    expect(t.sites['site-a']).toEqual({ shown: 0, engaged: 1 });
  });

  it('a close story joins the point; a far one starts another', () => {
    let t = fold(emptyTaste(), 'open', axis(0), 'a');
    t = fold(t, 'open', axis(0, 1, 0.3), 'b');
    expect(t.interests).toHaveLength(1);
    expect(t.interests[0]!.count).toBe(2);
    t = fold(t, 'open', axis(5), 'c');
    expect(t.interests).toHaveLength(2);
  });

  it('past MAX_INTERESTS the two closest merge', () => {
    let t = emptyTaste();
    for (let i = 0; i < MAX_INTERESTS; i++)
      t = fold(t, 'open', axis(i * 2), `p${i}`);
    expect(t.interests).toHaveLength(MAX_INTERESTS);
    // Close to point 0 but under the join bar: a new point, then a merge.
    t = fold(t, 'open', axis(100, 0, 60 / 127), 'extra');
    expect(t.interests).toHaveLength(MAX_INTERESTS);
    expect(t.interests.reduce((n, p) => n + p.count, 0)).toBe(
      MAX_INTERESTS + 1,
    );
  });

  it('less and skip go to dislikes and do not count as positives', () => {
    let t = fold(emptyTaste(), 'less', axis(3), 'x');
    t = fold(t, 'skip', axis(9), 'y');
    expect(t.interests).toHaveLength(0);
    expect(t.dislikes).toHaveLength(2);
    expect(t.dislikes[0]!.weight).toBe(Math.abs(EVENT_WEIGHT.less));
    expect(t.positives).toBe(0);
    expect(t.sites['site-a']?.engaged ?? 0).toBe(0);
  });

  it('a story with no vector only updates the site stats', () => {
    const t = fold(emptyTaste(), 'open', null, 'a', 'comic-site');
    expect(t.interests).toHaveLength(0);
    expect(t.sites['comic-site']).toEqual({ shown: 0, engaged: 1 });
  });

  it('weights halve every HALF_LIFE_MS; faded points drop on the next fold', () => {
    const t = fold(emptyTaste(), 'open', axis(0), 'a', 'site-a', NOW);
    expect(decayedWeight(t.interests[0]!, NOW + HALF_LIFE_MS)).toBeCloseTo(0.5);
    const later = fold(
      t,
      'open',
      axis(7),
      'b',
      'site-a',
      NOW + 4 * HALF_LIFE_MS,
    );
    expect(later.interests).toHaveLength(1);
    expect(decodeVec(later.interests[0]!.vec)![7]).toBe(127);
  });
});

describe('rankBatch', () => {
  it('cold start: bigger groups first, then newer; why says how many sites', () => {
    const r = rankBatch(
      emptyTaste(),
      [
        cand('new-lone', axis(1), { publishedAt: NOW }),
        cand('big', axis(2), { groupSize: 4, publishedAt: NOW - 3 * HOUR }),
        cand('old-lone', axis(3), { publishedAt: NOW - 10 * HOUR }),
      ],
      30,
      NOW,
    );
    expect(r.map((x) => x.id)).toEqual(['big', 'new-lone', 'old-lone']);
    expect(r[0]!.why).toEqual({ kind: 'sites', n: 4 });
    expect(r[1]!.why).toBeNull();
  });

  it('warm: a story near an interest outranks a far one of the same age', () => {
    const r = rankBatch(
      warm(),
      [cand('far', axis(9)), cand('near', axis(0, 1, 0.2))],
      30,
      NOW,
    );
    expect(r[0]!.id).toBe('near');
    expect(r[0]!.why).toEqual({ kind: 'interest', title: 'title w0' });
    expect(r[0]!.topic).toBe('i0');
    expect(r[1]!.topic).toBeNull();
  });

  it('a story near a dislike drops below a neutral one', () => {
    let t = warm();
    t = fold(t, 'less', axis(4), 'bad');
    const r = rankBatch(
      t,
      [cand('disliked', axis(4)), cand('neutral', axis(6))],
      30,
      NOW,
    );
    expect(r.map((x) => x.id)).toEqual(['neutral', 'disliked']);
  });

  it('two near-identical stories are not both picked while others remain', () => {
    const r = rankBatch(
      warm(),
      [cand('a', axis(0)), cand('a2', axis(0)), cand('b', axis(8))],
      2,
      NOW,
    );
    expect(r.map((x) => x.id).sort()).toEqual(['a', 'b']);
  });

  it('warm: 15% of the slots are exploration picks', () => {
    const cands = Array.from({ length: 60 }, (_, i) =>
      cand(`c${i}`, axis(i + 1), {
        siteId: `site-${i % 6}`,
        groupSize: (i % 3) + 1,
      }),
    );
    const r = rankBatch(warm(), cands, 20, NOW);
    expect(r).toHaveLength(20);
    expect(r.filter((x) => x.why?.kind === 'explore')).toHaveLength(3);
    expect(new Set(r.map((x) => x.id)).size).toBe(20);
  });

  it('stories with no vector are ranked, never dropped', () => {
    const r = rankBatch(
      warm(),
      [cand('comic', null), cand('n', axis(9))],
      30,
      NOW,
    );
    expect(r.map((x) => x.id).sort()).toEqual(['comic', 'n']);
  });

  it('a story still waiting for its vector gets the median interest, not zero', () => {
    const t = warm();
    const r = rankBatch(
      t,
      [
        cand('hi', axis(0)),
        cand('mid', axis(0, 1, 1)),
        cand('lo', axis(9)),
        cand('waiting', null, { pending: true }),
      ],
      30,
      NOW,
    );
    const at = (id: string) => r.findIndex((x) => x.id === id);
    expect(at('waiting')).toBeLessThan(at('lo'));
    expect(at('waiting')).toBeGreaterThan(at('hi'));
  });

  it('returns at most n', () => {
    const cands = Array.from({ length: 10 }, (_, i) => cand(`c${i}`, axis(i)));
    expect(rankBatch(emptyTaste(), cands, 4, NOW)).toHaveLength(4);
  });
});

it('test helpers: axis vectors are orthogonal', () => {
  expect(cosine(axis(0), norm(axis(0)), axis(1), norm(axis(1)))).toBe(0);
});
