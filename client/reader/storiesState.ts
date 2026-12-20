// The story list's state, as pure functions so it tests without React.
// The session list is stable: marking read or unread changes a story in place
// and never removes it; only a filter change starts a new list, and turning a
// site off takes its stories out (`dropSites`).
import type { StoryCard } from '../../shared/reader/types';
import { UNREAD_COUNT_CAP } from '../../shared/reader/marks';
import type { PrepareState, StoriesPage } from './api';

/** Stories asked for per `readerStories` call. */
export const STORIES_PAGE_SIZE = 40;
/** How many stories ahead of the reader are prepared. */
export const PREPARE_AHEAD = 10;

export interface StoriesState {
  /** Which filter and groups this list belongs to. */
  key: string;
  list: StoryCard[];
  cursor: StoriesPage['nextCursor'];
  /** No more pages. */
  done: boolean;
  /** Null until the first page arrives. Capped at UNREAD_COUNT_CAP. */
  unreadCount: number | null;
  /**
   * The unread count when the first page arrived: for an unread list, how
   * many stories the whole list holds (it pages through exactly that set).
   */
  startCount: number | null;
  /** The list is the ranked feed, served in batches (`nextBatch`). */
  ranked: boolean;
  /** Ranked: unread stories are left after the last batch. */
  more: boolean;
  /** Ranked: batches loaded so far. */
  batch: number;
}

export function emptyStories(key: string): StoriesState {
  return {
    key,
    list: [],
    cursor: null,
    done: false,
    unreadCount: null,
    startCount: null,
    ranked: false,
    more: false,
    batch: 0,
  };
}

export function appendPage(s: StoriesState, page: StoriesPage): StoriesState {
  const seen = new Set(s.list.map((c) => c.id));
  const batch = page.ranked ? s.batch + 1 : s.batch;
  const fresh = page.stories
    .filter((c) => !seen.has(c.id))
    .map((c) => (page.ranked ? { ...c, batch } : c));
  return {
    ...s,
    list: fresh.length ? [...s.list, ...fresh] : s.list,
    cursor: page.nextCursor,
    done: page.nextCursor === null,
    unreadCount: page.unreadCount,
    startCount: s.startCount ?? page.unreadCount,
    ranked: page.ranked,
    more: page.ranked && page.more,
    batch,
  };
}

/** "Show the next 30": a ranked list that has more opens again for one batch. */
export function nextBatch(s: StoriesState): StoriesState {
  if (!s.ranked || !s.more || !s.done) return s;
  return { ...s, done: false };
}

/**
 * How many stories the whole list will hold, for the progress bar
 * (feedback 2026-12-15: it measured pages loaded so far, so it jumped as more
 * loaded). Exact once every page is in; for an unread list, the unread count
 * when it started; otherwise what has loaded. Never less than what is loaded.
 */
export function storiesTotal(s: StoriesState): number {
  if (
    s.done ||
    s.ranked ||
    s.startCount === null ||
    !s.key.startsWith('unread|')
  )
    return s.list.length;
  return Math.max(s.startCount, s.list.length);
}

/** Share of the list passed: `seen` stories of `total`, 0 to 1. */
export function progressOf(seen: number, total: number): number {
  return total > 0 ? Math.min(1, Math.max(0, seen / total)) : 0;
}

function countAfter(n: number | null, delta: number): number | null {
  if (n === null || n >= UNREAD_COUNT_CAP) return n;
  return Math.max(0, Math.min(UNREAD_COUNT_CAP, n + delta));
}

/** Flips stories to read or unread in place; the count follows real flips. */
export function setRead(
  s: StoriesState,
  ids: string[],
  read: boolean,
): StoriesState {
  const want = new Set(ids);
  let flipped = 0;
  let changed = false;
  const list = s.list.map((c) => {
    // Another site's version on the card (its read mark shows there).
    const others = c.others.some((o) => want.has(o.id) && o.read !== read)
      ? c.others.map((o) => (want.has(o.id) ? { ...o, read } : o))
      : c.others;
    const flip = want.has(c.id) && c.read !== read;
    if (!flip && others === c.others) return c;
    changed = true;
    if (flip) flipped++;
    return { ...c, others, ...(flip ? { read } : {}) };
  });
  if (!changed) return s;
  return {
    ...s,
    list,
    unreadCount: countAfter(s.unreadCount, read ? -flipped : flipped),
  };
}

/**
 * Takes out the stories of sites the reader just turned off or unfollowed
 * (feedback 2026-12-16: "I stopped following a feed and the content stayed in
 * the feed"). Stories in `keep` stay: the pages already passed, so the pager
 * does not slide under the reader, and the story open in the reader view.
 * The counts drop by the unread stories taken out.
 */
export function dropSites(
  s: StoriesState,
  siteIds: ReadonlySet<string>,
  keep: ReadonlySet<string>,
): StoriesState {
  let unread = 0;
  const list = s.list.filter((c) => {
    if (!siteIds.has(c.siteId) || keep.has(c.id)) return true;
    if (!c.read) unread++;
    return false;
  });
  if (list.length === s.list.length) return s;
  return {
    ...s,
    list,
    unreadCount: countAfter(s.unreadCount, -unread),
    startCount:
      s.startCount === null ? null : Math.max(0, s.startCount - unread),
  };
}

export function setSaved(
  s: StoriesState,
  id: string,
  saved: boolean,
): StoriesState {
  return {
    ...s,
    list: s.list.map((c) =>
      c.id === id && c.saved !== saved ? { ...c, saved } : c,
    ),
  };
}

export function mergePrepared(
  s: StoriesState,
  states: PrepareState[],
): StoriesState {
  if (states.length === 0) return s;
  const byId = new Map(states.map((st) => [st.id, st]));
  return {
    ...s,
    list: s.list.map((c) => {
      const st = byId.get(c.id);
      if (!st) return c;
      return { ...c, imageState: st.imageState, image: st.image };
    }),
  };
}

/**
 * The next stories to prepare: from the one on screen (or the first, from the
 * landing page) onward, the first PREPARE_AHEAD not asked for yet.
 */
export function nextToPrepare(
  list: StoryCard[],
  index: number,
  requested: Set<string>,
): string[] {
  const out: string[] = [];
  for (let i = Math.max(index, 0); i < list.length; i++) {
    const id = list[i]!.id;
    if (requested.has(id)) continue;
    out.push(id);
    if (out.length === PREPARE_AHEAD) break;
  }
  return out;
}

/** Stories whose picture is still being made. */
export function stillPending(states: PrepareState[]): string[] {
  return states.filter((st) => st.imageState === 'pending').map((st) => st.id);
}
