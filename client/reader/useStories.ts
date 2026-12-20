// The story list for one filter and set of groups. Loads pages of 40 and keeps
// the session list stable: nothing leaves the list while reading, even once
// marked read. A filter or group change starts a new list; turning a site off
// takes its stories out.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, useUserId, type PrepareState } from './api';
import { baseKey } from './layoutHandoff';
import { createUserOutbox, safeStorage, type Outbox } from './outbox';
import {
  appendPage,
  dropSites as dropSitesState,
  emptyStories,
  mergePrepared as mergePreparedState,
  nextBatch,
  setRead,
  setSaved,
  storiesTotal,
  STORIES_PAGE_SIZE,
  type StoriesState,
} from './storiesState';

export type StoryFilter = 'unread' | 'read' | 'saved';

/** A ranked list hidden longer than this is rebuilt when it shows again. */
export const REBUILD_AFTER_MS = 3_600_000;

// One outbox per tab, for the signed-in user only: ops are stored per user and
// a sign-out or user change disposes the old outbox, so marks never go out
// under another account. Marks made signed out are never queued.
const userOutbox = createUserOutbox({ storage: safeStorage() });

/** Saving a story that is not a card of the list: its state lives with the caller. */
export interface SaveOutside {
  saved: boolean;
  onChange: (saved: boolean) => void;
}

export interface UseStories {
  list: StoryCard[];
  /** Null until the first page arrives. Show it with `formatUnreadCount`. */
  unreadCount: number | null;
  /** How many stories the whole list holds (`storiesTotal`). */
  total: number;
  loading: boolean;
  error: boolean;
  done: boolean;
  loadMore: () => void;
  /** Starts a fresh list from the first page, even for the same filter. */
  rebuild: () => void;
  /** The list is the ranked feed: it comes in batches. */
  ranked: boolean;
  /** Ranked: more unread stories are left after the loaded batches. */
  more: boolean;
  /** Ranked: "Show the next 30". */
  loadNext: () => void;
  markRead: (ids: string[]) => void;
  markUnread: (id: string) => void;
  toggleSave: (id: string, outside?: SaveOutside) => void;
  mergePrepared: (states: PrepareState[]) => void;
  /** Takes out these sites' stories, except those in `keep`. */
  dropSites: (siteIds: ReadonlySet<string>, keep: ReadonlySet<string>) => void;
  /** The list's whole state now, for handing to the other layout. */
  snapshot: () => StoriesState;
}

export function useStories(
  filter: StoryFilter,
  groupIds: string[],
  /** A list handed over by the other layout (`layoutHandoff`): kept, not refetched. */
  seed?: StoriesState | null,
): UseStories {
  const api = useReaderApi();
  const userId = useUserId();
  const signedIn = userId !== null;
  // `rebuild` bumps the generation, so the same filter can start a new list.
  const [generation, setGeneration] = useState(0);
  const key = `${filter}|${[...groupIds].sort().join(',')}#${generation}`;

  // A handed-over list for this same filter and groups starts as it was.
  const seeded = useRef(
    seed && baseKey(seed.key) === baseKey(key) ? { ...seed, key } : null,
  );
  const [state, setState] = useState<StoriesState>(
    () => seeded.current ?? emptyStories(key),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const loadingRef = useRef(false);
  const groupsRef = useRef(groupIds);
  groupsRef.current = groupIds;

  const outboxRef = useRef<Outbox | null>(null);
  useEffect(() => {
    outboxRef.current = userOutbox.forUser(userId, (ops) => api.mark(ops));
  }, [api, userId]);

  const load = useCallback(
    (from: StoriesState) => {
      if (loadingRef.current || from.done) return;
      loadingRef.current = true;
      setLoading(true);
      setError(false);
      const forKey = from.key;
      // A new list waits for marks still queued from an earlier session (the
      // app closed right after a swipe), so stories just read stay out of it.
      const queued =
        from.list.length === 0 && outboxRef.current
          ? outboxRef.current.flush()
          : Promise.resolve();
      queued
        .then(() =>
          api.stories({
            filter,
            groupIds: groupsRef.current,
            limit: STORIES_PAGE_SIZE,
            ...(from.cursor ? { cursor: from.cursor } : {}),
            // Unread without a cursor asks for a ranked batch (the server
            // decides from the reader's prefs); the next one leaves out every
            // story already shown.
            ...(filter === 'unread' && !from.cursor
              ? {
                  batch: from.batch + 1,
                  ...(from.list.length > 0
                    ? { exclude: from.list.map((c) => c.id).slice(-3000) }
                    : {}),
                }
              : {}),
          }),
        )
        .then(
          (page) => {
            setState((s) => (s.key === forKey ? appendPage(s, page) : s));
          },
          (err: unknown) => {
            console.error('[reader] loading stories failed', err);
            if (stateRef.current.key === forKey) setError(true);
          },
        )
        .finally(() => {
          // A request for a list since replaced must not clear the new one's flag.
          if (stateRef.current.key !== forKey) return;
          loadingRef.current = false;
          setLoading(false);
        });
    },
    [api, filter],
  );

  // A new filter or group set: a fresh list from the first page.
  useEffect(() => {
    // The first run after a handover keeps the list it was given.
    if (seeded.current?.key === key) {
      seeded.current = null;
      return;
    }
    seeded.current = null;
    const fresh = emptyStories(key);
    stateRef.current = fresh;
    setState(fresh);
    loadingRef.current = false;
    load(fresh);
  }, [key, load]);

  const rebuild = useCallback(() => {
    setGeneration((g) => g + 1);
  }, []);

  const loadMore = useCallback(() => {
    load(stateRef.current);
  }, [load]);

  const loadNext = useCallback(() => {
    const opened = nextBatch(stateRef.current);
    if (opened === stateRef.current) return;
    stateRef.current = opened;
    setState(opened);
    load(opened);
  }, [load]);

  // A ranked list is rebuilt when the app comes back after an hour away.
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (
        hiddenAt !== null &&
        Date.now() - hiddenAt > REBUILD_AFTER_MS &&
        stateRef.current.ranked
      )
        setGeneration((g) => g + 1);
      hiddenAt = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const mark = useCallback((ids: string[], read: boolean) => {
    const at = Date.now();
    const flip = new Set<string>();
    for (const c of stateRef.current.list) {
      if (ids.includes(c.id) && c.read !== read) flip.add(c.id);
      // Another site's version of a card's story, opened in the reader view.
      for (const o of c.others)
        if (ids.includes(o.id) && o.read !== read) flip.add(o.id);
    }
    if (flip.size === 0) return;
    setState((s) => setRead(s, [...flip], read));
    for (const s of flip) outboxRef.current?.add({ s, r: read, at });
  }, []);

  const markRead = useCallback(
    (ids: string[]) => {
      mark(ids, true);
    },
    [mark],
  );
  const markUnread = useCallback(
    (id: string) => {
      mark([id], false);
    },
    [mark],
  );

  const toggleSave = useCallback(
    (id: string, outside?: SaveOutside) => {
      if (!signedIn) return;
      const current = stateRef.current.list.find((c) => c.id === id);
      if (!current) {
        // A version that is not a card of the list (another site's copy).
        if (!outside) return;
        const want = !outside.saved;
        outside.onChange(want);
        api.save(id, want).then(outside.onChange, (err: unknown) => {
          console.error('[reader] saving failed', err);
          outside.onChange(!want);
        });
        return;
      }
      const want = !current.saved;
      setState((s) => setSaved(s, id, want));
      api.save(id, want).then(
        (saved) => {
          setState((s) => setSaved(s, id, saved));
        },
        (err: unknown) => {
          console.error('[reader] saving failed', err);
          setState((s) => setSaved(s, id, !want));
        },
      );
    },
    [api, signedIn],
  );

  const mergePrepared = useCallback((states: PrepareState[]) => {
    setState((s) => mergePreparedState(s, states));
  }, []);

  const dropSites = useCallback(
    (siteIds: ReadonlySet<string>, keep: ReadonlySet<string>) => {
      setState((s) => dropSitesState(s, siteIds, keep));
    },
    [],
  );

  const snapshot = useCallback(() => stateRef.current, []);

  return {
    list: state.list,
    unreadCount: state.unreadCount,
    total: storiesTotal(state),
    loading,
    error,
    done: state.done,
    loadMore,
    rebuild,
    ranked: state.ranked,
    more: state.more,
    loadNext,
    markRead,
    markUnread,
    toggleSave,
    mergePrepared,
    dropSites,
    snapshot,
  };
}
