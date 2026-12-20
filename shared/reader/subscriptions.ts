// Per-user subscription rules, pure so the client can reuse them. A site's
// on/off choice belongs to the site: siteOff wins over every group.
import type { CatalogGroup } from './catalog';
import { MARK_TTL_MS } from './marks';

export const MAX_USER_SITES = 100;

/**
 * How far back a newly followed source starts: its last day of stories, not
 * the whole unread window (owner, 2026-12-15).
 */
export const NEW_SOURCE_WINDOW_MS = 24 * 3_600_000;

export interface Prefs {
  groups: string[];
  /** Sites turned on although no subscribed group contained them then. */
  siteOn: string[];
  /** Sites turned off; off means off everywhere. */
  siteOff: string[];
  /** Sites the user added by address (`u_…` ids). */
  mySites: string[];
  onboarded: boolean;
  /**
   * Whether turning pages and opening stories mark them read. Missing means
   * yes; the menu turns it off (owner, 2026-12-15).
   */
  trackRead?: boolean | undefined;
  /**
   * Whether the same story from several followed sites shows once, as a
   * group. Missing means yes.
   */
  groupStories?: boolean | undefined;
  /** Whether the Unread list is ranked for the reader. Missing means yes. */
  rankFeed?: boolean | undefined;
  /** Stories per ranked batch. Missing means DEFAULT_BATCH. */
  batchSize?: BatchSize | undefined;
  /** Whether cards say why they are there. Missing means yes. */
  showWhy?: boolean | undefined;
}

export const BATCH_SIZES = [20, 30, 50, 100] as const;
export type BatchSize = (typeof BATCH_SIZES)[number];
/** Stories in a ranked batch when the reader has not chosen. */
export const DEFAULT_BATCH: BatchSize = 100;

export type PrefsOp =
  | { op: 'subscribe' | 'unsubscribe'; groupId: string }
  | { op: 'siteOn' | 'siteOff'; siteId: string }
  | { op: 'removeMySite'; siteId: string }
  | { op: 'onboarded' }
  | { op: 'trackRead'; on: boolean }
  | { op: 'groupStories'; on: boolean }
  | { op: 'rankFeed'; on: boolean }
  | { op: 'showWhy'; on: boolean }
  | { op: 'batchSize'; size: BatchSize };

export function emptyPrefs(): Prefs {
  return {
    groups: [],
    siteOn: [],
    siteOff: [],
    mySites: [],
    onboarded: false,
  };
}

const add = (list: string[], id: string): string[] =>
  list.includes(id) ? list : [...list, id];
const drop = (list: string[], id: string): string[] =>
  list.includes(id) ? list.filter((x) => x !== id) : list;

/** Sites of subscribed groups, plus siteOn and mySites, minus siteOff. */
export function activeSiteIds(
  p: Prefs,
  groups: Map<string, CatalogGroup>,
): Set<string> {
  const out = new Set<string>();
  for (const g of p.groups) {
    for (const id of groups.get(g)?.siteIds ?? []) out.add(id);
  }
  for (const id of p.siteOn) out.add(id);
  for (const id of p.mySites) out.add(id);
  for (const id of p.siteOff) out.delete(id);
  return out;
}

function coveredByGroup(
  p: Prefs,
  siteId: string,
  groups: Map<string, CatalogGroup>,
): boolean {
  return p.groups.some((g) => groups.get(g)?.siteIds.includes(siteId));
}

export function applyPrefsOp<P extends Prefs>(
  p: P,
  op: PrefsOp,
  groups: Map<string, CatalogGroup>,
): P {
  switch (op.op) {
    case 'subscribe':
      return { ...p, groups: add(p.groups, op.groupId) };
    case 'unsubscribe':
      return { ...p, groups: drop(p.groups, op.groupId) };
    case 'siteOff':
      return {
        ...p,
        siteOff: add(p.siteOff, op.siteId),
        siteOn: drop(p.siteOn, op.siteId),
      };
    case 'siteOn': {
      const siteOff = drop(p.siteOff, op.siteId);
      const covered =
        coveredByGroup(p, op.siteId, groups) || p.mySites.includes(op.siteId);
      return {
        ...p,
        siteOff,
        siteOn: covered ? p.siteOn : add(p.siteOn, op.siteId),
      };
    }
    case 'removeMySite':
      return {
        ...p,
        mySites: drop(p.mySites, op.siteId),
        siteOn: drop(p.siteOn, op.siteId),
        siteOff: drop(p.siteOff, op.siteId),
      };
    case 'onboarded':
      return { ...p, onboarded: true };
    case 'trackRead':
      return { ...p, trackRead: op.on };
    case 'groupStories':
      return { ...p, groupStories: op.on };
    case 'rankFeed':
      return { ...p, rankFeed: op.on };
    case 'showWhy':
      return { ...p, showWhy: op.on };
    case 'batchSize':
      return { ...p, batchSize: op.size };
  }
}

/**
 * Add a user-added site to mySites (and clear it from siteOff). Returns null
 * when that would pass the cap; re-adding a site already there is fine.
 */
export function addMySite<P extends Prefs>(p: P, siteId: string): P | null {
  if (!p.mySites.includes(siteId) && p.mySites.length >= MAX_USER_SITES)
    return null;
  return {
    ...p,
    mySites: add(p.mySites, siteId),
    siteOff: drop(p.siteOff, siteId),
  };
}

/**
 * The start times after a change from `before` (null: no prefs yet) to
 * `after`: every site that is active now but was not before starts 24 hours
 * before `now`, so following a group or site brings only its last day. Sites
 * already active keep their time; a time older than the unread window limits
 * nothing, so it is dropped.
 */
export function stampSiteSince(
  before: Prefs | null,
  after: Prefs,
  since: Record<string, number> | undefined,
  groups: Map<string, CatalogGroup>,
  now: number,
): Record<string, number> {
  const was = before ? activeSiteIds(before, groups) : new Set<string>();
  const out: Record<string, number> = {};
  for (const [id, at] of Object.entries(since ?? {}))
    if (at > now - MARK_TTL_MS) out[id] = at;
  for (const id of activeSiteIds(after, groups))
    if (!was.has(id)) out[id] = now - NEW_SOURCE_WINDOW_MS;
  return out;
}
