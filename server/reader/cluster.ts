// Grouping the same story from different sites: the pure part. The hourly pass
// (clusterPass.ts) embeds new stories and hands them here with the last 48
// hours of vectors; this decides which group each joins. No database, no
// network, so it tests on plain arrays.
//
// Design: docs/superpowers/specs/2026-12-16-story-grouping-design.md. AI is
// used only to decide which stories belong together (owner, 2026-12-16); no
// text is ever written or rewritten by it.
import { catalog } from '../../shared/reader/catalog';

/** Embedding size (text-embedding-3-small shortened; Matryoshka). */
export const VEC_DIMS = 512;
/** Join a group: similarity to its nearest member at least this. */
export const JOIN_MIN = 0.7;
/** …and to the group's anchor at least this, so a group cannot drift. */
export const ANCHOR_MIN = 0.62;
/**
 * Bigger groups need a closer match. A story only has to resemble one member,
 * so every member is another chance of a chance match, and a large group drifts
 * from one event into a whole topic. Past GROW_FROM members the join and anchor
 * bars rise GROW_PER_DOUBLING for each doubling of the group, up to BAR_MAX.
 * Replaying 48 h of prod (2026-12-17): pairs in a group that look like different
 * events fell from 4.3% to 1.0%, with 36.0% of stories grouped instead of 36.5%.
 */
export interface Thresholds {
  join: number;
  anchor: number;
  growFrom: number;
  growPerDoubling: number;
  barMax: number;
}
export const GROW_FROM = 4;
export const GROW_PER_DOUBLING = 0.03;
export const BAR_MAX = 0.85;
export const THRESHOLDS: Thresholds = {
  join: JOIN_MIN,
  anchor: ANCHOR_MIN,
  growFrom: GROW_FROM,
  growPerDoubling: GROW_PER_DOUBLING,
  barMax: BAR_MAX,
};

/** How much the bars have risen for a group of this many members. */
export function barRise(members: number, t: Thresholds = THRESHOLDS): number {
  if (members <= t.growFrom) return 0;
  return Math.min(
    t.barMax - t.join,
    t.growPerDoubling * Math.log2(members / t.growFrom),
  );
}
/** A second story from a site already in the group needs this (follow-ups differ). */
export const SAME_SITE_MIN = 0.9;
/** A story this close to its own site's earlier post is a repeating title. */
export const TEMPLATE_MIN = 0.95;
/** A group takes members for this long after its first story. */
export const GROUP_SPAN_MS = 48 * 3_600_000;
/** The anchor is the mean of this many first members, then frozen. */
export const ANCHOR_MEMBERS = 3;
/** Words of feed text embedded after the title. */
const LEAD_WORDS = 60;
/** Fewer words than this after cleaning: too little to group on. */
const MIN_WORDS = 6;

/** Groups whose posts never group: comics, satire and newsletters. */
const UNGROUPED_GROUPS = new Set(['comics', 'humor', 'newsletters']);

export function siteGroups(siteId: string): boolean {
  if (siteId.startsWith('n_')) return false; // a newsletter, by email
  const site = catalog.siteById.get(siteId);
  if (!site) return true; // a user-added site groups like any other
  return !site.groupIds.some((g) => UNGROUPED_GROUPS.has(g));
}

const SEPARATORS = [' | ', ' - ', ' — ', ' – ', ' :: '];
const PREFIX =
  /^(live|watch|video|opinion|analysis|exclusive|breaking|update|updated|podcast)\s*[:|-]\s*/i;

function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The title without the site's own branding ("… | NPR", "Fed holds - BBC
 * News") or a label prefix ("LIVE:", "Opinion:"), so two sites' versions are
 * not pushed apart by their names.
 */
export function cleanTitle(title: string, siteName: string): string {
  let t = title.trim().replace(PREFIX, '');
  const site = squash(siteName);
  for (let changed = true; changed;) {
    changed = false;
    for (const sep of SEPARATORS) {
      const at = t.lastIndexOf(sep);
      if (at <= 0) continue;
      const tail = squash(t.slice(at + sep.length));
      if (tail && site && (site.includes(tail) || tail.includes(site))) {
        t = t.slice(0, at).trim();
        changed = true;
      }
    }
  }
  return t;
}

/** What is embedded: the cleaned title, then the first words of the feed text. */
export function embedInput(
  title: string,
  siteName: string,
  text: string,
): string | null {
  const head = cleanTitle(title, siteName);
  const lead = text.split(/\s+/).filter(Boolean).slice(0, LEAD_WORDS).join(' ');
  const words = `${head} ${lead}`
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length < MIN_WORDS) return null;
  return lead ? `${head}\n${lead}` : head;
}

// ─── Vectors ─────────────────────────────────────────────────────────────────

/** A float vector as int8 (scaled to its largest component). Direction is kept. */
export function quantize(v: readonly number[]): Int8Array {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  const out = new Int8Array(v.length);
  if (max === 0) return out;
  for (let i = 0; i < v.length; i++) out[i] = Math.round((v[i]! / max) * 127);
  return out;
}

export function encodeVec(v: Int8Array): string {
  let s = '';
  for (const b of new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
    s += String.fromCharCode(b);
  return btoa(s);
}

export function decodeVec(s: string): Int8Array | null {
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    return null;
  }
  if (bin.length !== VEC_DIMS) return null;
  const out = new Int8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = (bin.charCodeAt(i) << 24) >> 24;
  return out;
}

export function norm(v: Int8Array): number {
  let n = 0;
  for (const x of v) n += x * x;
  return Math.sqrt(n);
}

/** Cosine similarity of two int8 vectors with known norms. */
export function cosine(
  a: Int8Array,
  na: number,
  b: Int8Array,
  nb: number,
): number {
  if (na === 0 || nb === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot / (na * nb);
}

/** The anchor after a member joins: the running mean of unit vectors, re-quantized. */
export function addToAnchor(
  anchor: Int8Array,
  members: number,
  v: Int8Array,
): Int8Array {
  const na = norm(anchor) || 1;
  const nv = norm(v) || 1;
  const sum = Array.from(anchor, (x, i) => (x / na) * members + v[i]! / nv);
  return quantize(sum);
}

// ─── Assignment ──────────────────────────────────────────────────────────────

/** A story already in the window (has a vector and a group). */
export interface WindowStory {
  id: string;
  siteId: string;
  publishedAt: number;
  clusterId: string;
  vec: Int8Array;
  template: boolean;
}

/** A group with 2+ members. A lone story's group is itself, with no record. */
export interface ClusterState {
  id: string;
  firstAt: number;
  members: number;
  anchor: Int8Array;
}

export interface NewStory {
  id: string;
  siteId: string;
  publishedAt: number;
  /** Null: not groupable (no vector); it becomes its own group. */
  vec: Int8Array | null;
}

export interface Assignment {
  id: string;
  clusterId: string;
  template: boolean;
}

export interface AssignResult {
  assignments: Assignment[];
  /** Groups created or changed by this pass. */
  clusters: ClusterState[];
  /** Merges: every story of `from` now belongs to `to`. */
  merges: { from: string; to: string }[];
}

interface Entry extends WindowStory {
  norm: number;
}

/**
 * File each new story, oldest first, into a group of the window (including the
 * stories this pass already filed), or a new group of its own.
 */
export function assignClusters(
  window: WindowStory[],
  existing: ClusterState[],
  fresh: NewStory[],
  t: Thresholds = THRESHOLDS,
): AssignResult {
  const entries: Entry[] = window.map((w) => ({ ...w, norm: norm(w.vec) }));
  const clusters = new Map(existing.map((c) => [c.id, c]));
  const changed = new Set<string>();
  const merges: { from: string; to: string }[] = [];
  const assignments: Assignment[] = [];

  /** The group a story's cluster id resolves to after merges. */
  const redirect = new Map<string, string>();
  const resolve = (id: string): string => {
    let at = id;
    for (let next = redirect.get(at); next; next = redirect.get(at)) at = next;
    return at;
  };
  /** A lone story's group, as if it were a record: its own vector. */
  const groupOf = (e: Entry): ClusterState =>
    clusters.get(resolve(e.clusterId)) ?? {
      id: resolve(e.clusterId),
      firstAt: e.publishedAt,
      members: 1,
      anchor: e.vec,
    };

  const ordered = [...fresh].sort(
    (a, b) => a.publishedAt - b.publishedAt || (a.id < b.id ? -1 : 1),
  );
  for (const s of ordered) {
    if (!s.vec) {
      assignments.push({ id: s.id, clusterId: s.id, template: false });
      continue;
    }
    const sn = norm(s.vec);
    // Best similarity per group, and whether the story repeats its own site.
    const best = new Map<string, number>();
    let template = false;
    for (const e of entries) {
      if (e.id === s.id) continue;
      const sim = cosine(s.vec, sn, e.vec, e.norm);
      if (e.siteId === s.siteId && sim >= TEMPLATE_MIN) template = true;
      if (e.template) continue;
      const g = resolve(e.clusterId);
      const bar = e.siteId === s.siteId ? SAME_SITE_MIN : t.join;
      if (sim < bar) continue;
      if (sim > (best.get(g) ?? -1)) best.set(g, sim);
    }

    let chosen: ClusterState | null = null;
    if (!template) {
      const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
      const fits: ClusterState[] = [];
      for (const [g, sim] of ranked) {
        const first = entries.find((e) => resolve(e.clusterId) === g);
        if (!first) continue;
        const c = groupOf(first);
        if (s.publishedAt - c.firstAt > GROUP_SPAN_MS) continue;
        const rise = barRise(c.members, t);
        if (sim < t.join + rise) continue;
        if (cosine(s.vec, sn, c.anchor, norm(c.anchor)) < t.anchor + rise)
          continue;
        fits.push(c);
      }
      chosen = fits[0] ?? null;
      // The story bridges two groups whose anchors agree: one event, merge.
      // Not when both hold a story from one site: that site kept them apart
      // (a follow-up), and a bridge must not undo the same-site bar.
      const sitesOf = (g: string): Set<string> =>
        new Set(
          entries
            .filter((e) => resolve(e.clusterId) === g)
            .map((e) => e.siteId),
        );
      for (const other of fits.slice(1)) {
        if (!chosen) break;
        const a = chosen.anchor;
        const b = other.anchor;
        const bar = t.join + barRise(chosen.members + other.members, t);
        if (cosine(a, norm(a), b, norm(b)) < bar) continue;
        const mine = sitesOf(chosen.id);
        if ([...sitesOf(other.id)].some((site) => mine.has(site))) continue;
        const [keep, drop] =
          other.members > chosen.members ? [other, chosen] : [chosen, other];
        redirect.set(drop.id, keep.id);
        merges.push({ from: drop.id, to: keep.id });
        const merged: ClusterState = {
          id: keep.id,
          firstAt: Math.min(keep.firstAt, drop.firstAt),
          members: keep.members + drop.members,
          anchor: keep.anchor,
        };
        clusters.set(keep.id, merged);
        clusters.delete(drop.id);
        changed.delete(drop.id);
        changed.add(keep.id);
        chosen = merged;
      }
    }

    let clusterId = s.id;
    if (chosen) {
      clusterId = chosen.id;
      const anchor =
        chosen.members < ANCHOR_MEMBERS
          ? addToAnchor(chosen.anchor, chosen.members, s.vec)
          : chosen.anchor;
      clusters.set(chosen.id, {
        ...chosen,
        members: chosen.members + 1,
        anchor,
      });
      changed.add(chosen.id);
    }
    assignments.push({ id: s.id, clusterId, template });
    entries.push({
      id: s.id,
      siteId: s.siteId,
      publishedAt: s.publishedAt,
      clusterId,
      vec: s.vec,
      template,
      norm: sn,
    });
  }

  // Merges change earlier assignments of this pass too.
  for (const a of assignments) a.clusterId = resolve(a.clusterId);
  return {
    assignments,
    clusters: [...changed].flatMap((id) => {
      const c = clusters.get(id);
      return c ? [c] : [];
    }),
    merges,
  };
}
