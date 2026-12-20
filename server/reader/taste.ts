// A reader's taste, and ranking a batch of stories with it. Pure: no database,
// no network, so it tests on plain arrays. The vectors are the grouping pass's
// story embeddings (readerStoryVec); nothing here calls AI or writes text.
//
// Design: docs/superpowers/specs/2026-12-20-top-stories-reranker-design.md.
// All numbers are the design's starting values, to be tuned on real reading.
import type { Why } from '../../shared/reader/types';
import { cosine, decodeVec, encodeVec, norm, quantize } from './cluster';

export type EngageKind =
  'open' | 'read' | 'original' | 'save' | 'less' | 'skip';

/** How much each kind of event says about taste. Negative: a dislike. */
export const EVENT_WEIGHT: Record<EngageKind, number> = {
  open: 1,
  read: 2,
  original: 2,
  save: 3,
  less: -3,
  skip: -0.3,
};

/** A story this close to an interest point joins it. */
export const JOIN_INTEREST = 0.55;
export const MAX_INTERESTS = 8;
export const MAX_DISLIKES = 4;
/** Weights halve over this long without a new event. */
export const HALF_LIFE_MS = 30 * 24 * 3_600_000;
/** A point faded below this weight is dropped. */
export const WEIGHT_FLOOR = 0.2;
/** Until this many positive events, ranking ignores interests and dislikes. */
export const COLD_START_POSITIVES = 15;
/** A dislike counts only past this closeness. */
export const DISLIKE_MIN = 0.5;
/** A story this close to one already picked waits until nothing else is left. */
export const VARIETY_MAX = 0.8;
/** Share of a warm batch given to stories outside the reader's usual. */
export const EXPLORE_SHARE = 0.15;
/** A story this close to an interest is paged under it (topic `i<n>`). */
export const TOPIC_MIN = 0.45;
/** An interest point counts fully from this weight up. */
const FULL_WEIGHT = 5;
const GROUP_COEF = 0.15;
const SITE_COEF = 0.1;
const DISLIKE_COEF = 0.8;
/** Score lost per 12 hours of age. */
const AGE_PER_12H = 0.1;

export interface TastePoint {
  /** int8, base64, as readerStoryVec. */
  vec: string;
  /** Weight as of `lastAt`; see decayedWeight. */
  weight: number;
  count: number;
  lastAt: number;
  exampleId: string;
  exampleTitle: string;
  /** The weight of the event that set the example, so the strongest wins. */
  exampleWeight: number;
}

export interface SiteStats {
  shown: number;
  engaged: number;
}

export interface Taste {
  interests: TastePoint[];
  dislikes: TastePoint[];
  sites: Record<string, SiteStats>;
  positives: number;
  updatedAt: number;
}

export function emptyTaste(): Taste {
  return { interests: [], dislikes: [], sites: {}, positives: 0, updatedAt: 0 };
}

export function decayedWeight(p: TastePoint, now: number): number {
  const age = Math.max(0, now - p.lastAt);
  return p.weight * Math.pow(0.5, age / HALF_LIFE_MS);
}

export interface FoldInput {
  storyId: string;
  siteId: string | null;
  title: string;
  vec: Int8Array | null;
  kind: EngageKind;
}

function unit(v: Int8Array): number[] {
  const n = norm(v) || 1;
  return Array.from(v, (x) => x / n);
}

/** The weighted mean direction of two points, re-quantized. */
function blend(a: Int8Array, wa: number, b: Int8Array, wb: number): Int8Array {
  const ua = unit(a);
  const ub = unit(b);
  return quantize(ua.map((x, i) => x * wa + ub[i]! * wb));
}

function merge(a: TastePoint, b: TastePoint, now: number): TastePoint {
  const wa = decayedWeight(a, now);
  const wb = decayedWeight(b, now);
  const va = decodeVec(a.vec);
  const vb = decodeVec(b.vec);
  const ex = a.exampleWeight >= b.exampleWeight ? a : b;
  return {
    vec: va && vb ? encodeVec(blend(va, wa, vb, wb)) : (va ? a : b).vec,
    weight: wa + wb,
    count: a.count + b.count,
    lastAt: now,
    exampleId: ex.exampleId,
    exampleTitle: ex.exampleTitle,
    exampleWeight: ex.exampleWeight,
  };
}

/** Adds one story to a list of points: joins the nearest, or starts one. */
function addPoint(
  points: TastePoint[],
  e: FoldInput & { vec: Int8Array },
  w: number,
  max: number,
  now: number,
): TastePoint[] {
  const alive = points.filter((p) => decayedWeight(p, now) >= WEIGHT_FLOOR);
  const nv = norm(e.vec);
  let best = -1;
  let bestCos = -Infinity;
  alive.forEach((p, i) => {
    const pv = decodeVec(p.vec);
    if (!pv) return;
    const c = cosine(e.vec, nv, pv, norm(pv));
    if (c > bestCos) {
      bestCos = c;
      best = i;
    }
  });
  if (best >= 0 && bestCos >= JOIN_INTEREST) {
    const p = alive[best]!;
    const pw = decayedWeight(p, now);
    const pv = decodeVec(p.vec)!;
    const stronger = w > p.exampleWeight;
    alive[best] = {
      vec: encodeVec(blend(pv, pw, e.vec, w)),
      weight: pw + w,
      count: p.count + 1,
      lastAt: now,
      exampleId: stronger ? e.storyId : p.exampleId,
      exampleTitle: stronger ? e.title : p.exampleTitle,
      exampleWeight: stronger ? w : p.exampleWeight,
    };
    return alive;
  }
  const next = [
    ...alive,
    {
      vec: encodeVec(e.vec),
      weight: w,
      count: 1,
      lastAt: now,
      exampleId: e.storyId,
      exampleTitle: e.title,
      exampleWeight: w,
    },
  ];
  if (next.length <= max) return next;
  // Too many: merge the two closest.
  const vecs = next.map((p) => decodeVec(p.vec));
  let pair: [number, number] = [0, 1];
  let pairCos = -Infinity;
  for (let i = 0; i < next.length; i++)
    for (let j = i + 1; j < next.length; j++) {
      const a = vecs[i];
      const b = vecs[j];
      if (!a || !b) continue;
      const c = cosine(a, norm(a), b, norm(b));
      if (c > pairCos) {
        pairCos = c;
        pair = [i, j];
      }
    }
  const [i, j] = pair;
  const merged = merge(next[i]!, next[j]!, now);
  return [...next.filter((_, k) => k !== i && k !== j), merged];
}

/** The taste after one event. */
export function foldEvent(t: Taste, e: FoldInput, now: number): Taste {
  const w = EVENT_WEIGHT[e.kind];
  const positive = w > 0;
  const sites = { ...t.sites };
  if (positive && e.siteId) {
    const s = sites[e.siteId] ?? { shown: 0, engaged: 0 };
    sites[e.siteId] = { ...s, engaged: s.engaged + 1 };
  }
  let { interests, dislikes } = t;
  if (e.vec) {
    const withVec = { ...e, vec: e.vec };
    if (positive)
      interests = addPoint(interests, withVec, w, MAX_INTERESTS, now);
    else dislikes = addPoint(dislikes, withVec, -w, MAX_DISLIKES, now);
  }
  return {
    interests,
    dislikes,
    sites,
    positives: t.positives + (positive ? 1 : 0),
    updatedAt: now,
  };
}

/** Counts stories shown in a ranked batch, per site, for the site prior. */
export function countShown(t: Taste, siteIds: string[], now: number): Taste {
  const sites = { ...t.sites };
  for (const id of siteIds) {
    const s = sites[id] ?? { shown: 0, engaged: 0 };
    sites[id] = { ...s, shown: s.shown + 1 };
  }
  return { ...t, sites, updatedAt: now };
}

// ─── Ranking ─────────────────────────────────────────────────────────────────

export interface Candidate {
  id: string;
  siteId: string;
  publishedAt: number;
  /** Null: never embedded (comics, short items) or not embedded yet. */
  vec: Int8Array | null;
  /** Members of its group on the reader's sites, itself included. */
  groupSize: number;
  /** Still waiting for the hourly grouping pass, so no vector yet. */
  pending: boolean;
}

export interface Ranked {
  id: string;
  score: number;
  /** `i<n>` when paged under interest n; null to page by site group. */
  topic: string | null;
  why: Why | null;
}

interface Scored {
  c: Candidate;
  score: number;
  interestIdx: number;
  interestCos: number;
}

interface LivePoint {
  vec: Int8Array;
  n: number;
  weight: number;
  p: TastePoint;
}

function livePoints(points: TastePoint[], now: number): LivePoint[] {
  const out: LivePoint[] = [];
  for (const p of points) {
    const vec = decodeVec(p.vec);
    const weight = decayedWeight(p, now);
    if (vec && weight >= WEIGHT_FLOOR)
      out.push({ vec, n: norm(vec), weight, p });
  }
  return out;
}

function siteRate(s: SiteStats | undefined): number {
  return ((s?.engaged ?? 0) + 1) / ((s?.shown ?? 0) + 10);
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function scoreAll(t: Taste, cands: Candidate[], now: number): Scored[] {
  const warmTaste = t.positives >= COLD_START_POSITIVES;
  const interests = warmTaste ? livePoints(t.interests, now) : [];
  const dislikes = warmTaste ? livePoints(t.dislikes, now) : [];
  const rates = Object.values(t.sites).map(siteRate);
  const avgRate = rates.length
    ? rates.reduce((a, b) => a + b, 0) / rates.length
    : siteRate(undefined);

  const parts = cands.map((c) => {
    let interest = 0;
    let interestIdx = -1;
    let interestCos = 0;
    let dislike = 0;
    if (c.vec) {
      const nv = norm(c.vec);
      interests.forEach((p, i) => {
        const cos = cosine(c.vec!, nv, p.vec, p.n);
        const v = cos * Math.min(1, p.weight / FULL_WEIGHT);
        if (v > interest) {
          interest = v;
          interestIdx = i;
          interestCos = cos;
        }
      });
      for (const d of dislikes) {
        const cos = cosine(c.vec, nv, d.vec, d.n);
        if (cos > DISLIKE_MIN) dislike = Math.max(dislike, cos);
      }
    }
    const base =
      GROUP_COEF * Math.log2(Math.max(1, c.groupSize)) +
      SITE_COEF * (siteRate(t.sites[c.siteId]) - avgRate) -
      (AGE_PER_12H * Math.max(0, now - c.publishedAt)) / (12 * 3_600_000);
    return { c, interest, interestIdx, interestCos, dislike, base };
  });
  // A story still waiting for its vector is not buried for being new.
  const typical = warmTaste
    ? median(parts.filter((x) => x.c.vec).map((x) => x.interest))
    : 0;
  return parts.map((x) => ({
    c: x.c,
    score:
      x.base +
      (x.c.vec ? x.interest : x.c.pending ? typical : 0) -
      DISLIKE_COEF * x.dislike,
    interestIdx: x.interestIdx,
    interestCos: x.interestCos,
  }));
}

function whyOf(s: Scored, interests: TastePoint[]): Why | null {
  if (s.c.groupSize >= 3) return { kind: 'sites', n: s.c.groupSize };
  if (s.interestIdx >= 0 && s.interestCos >= TOPIC_MIN)
    return { kind: 'interest', title: interests[s.interestIdx]!.exampleTitle };
  return null;
}

/**
 * The best `n` stories, in order. Near-duplicates wait until nothing else is
 * left; in a warm taste, EXPLORE_SHARE of the slots go to the biggest groups
 * and the sites the reader is shown least, spread through the batch.
 */
export function rankBatch(
  t: Taste,
  cands: Candidate[],
  n: number,
  now: number,
): Ranked[] {
  if (n <= 0 || cands.length === 0) return [];
  const warmTaste = t.positives >= COLD_START_POSITIVES;
  // Indexes into t.interests, as livePoints keeps order and drops faded ones.
  const live = warmTaste
    ? t.interests.filter(
        (p) => decodeVec(p.vec) && decayedWeight(p, now) >= WEIGHT_FLOOR,
      )
    : [];
  const scored = scoreAll(t, cands, now).sort(
    (a, b) => b.score - a.score || b.c.publishedAt - a.c.publishedAt,
  );
  const explore = warmTaste ? Math.floor(n * EXPLORE_SHARE) : 0;
  const main = Math.min(n - explore, scored.length);

  const picked: Scored[] = [];
  const waiting: Scored[] = [];
  const tooClose = (s: Scored) =>
    s.c.vec !== null &&
    picked.some(
      (p) =>
        p.c.vec !== null &&
        cosine(s.c.vec!, norm(s.c.vec!), p.c.vec, norm(p.c.vec)) >= VARIETY_MAX,
    );
  for (const s of scored) {
    if (picked.length >= main) break;
    if (tooClose(s)) waiting.push(s);
    else picked.push(s);
  }
  const used = new Set(picked.map((s) => s.c.id));

  const extra: Scored[] = [];
  const rest = () => scored.filter((s) => !used.has(s.c.id));
  for (let k = 0; k < explore; k++) {
    const left = rest();
    if (left.length === 0) break;
    const s =
      k % 2 === 0
        ? left.reduce((a, b) => (b.c.groupSize > a.c.groupSize ? b : a))
        : left.reduce((a, b) =>
            (t.sites[b.c.siteId]?.shown ?? 0) <
            (t.sites[a.c.siteId]?.shown ?? 0)
              ? b
              : a,
          );
    extra.push(s);
    used.add(s.c.id);
  }
  // Short of stories: the near-duplicates that waited, best first.
  for (const s of waiting) {
    if (picked.length + extra.length >= n) break;
    if (used.has(s.c.id)) continue;
    picked.push(s);
    used.add(s.c.id);
  }

  const toRanked = (s: Scored, exploring: boolean): Ranked => ({
    id: s.c.id,
    score: s.score,
    topic:
      s.interestIdx >= 0 && s.interestCos >= TOPIC_MIN
        ? `i${s.interestIdx}`
        : null,
    why: exploring ? { kind: 'explore' } : whyOf(s, live),
  });
  const out = picked.map((s) => toRanked(s, false));
  // Spread the exploration picks evenly through the batch.
  extra.forEach((s, k) => {
    const at = Math.round(
      ((k + 1) * (out.length + extra.length)) / (extra.length + 1),
    );
    out.splice(Math.min(at, out.length), 0, toRanked(s, true));
  });
  return out.slice(0, n);
}
