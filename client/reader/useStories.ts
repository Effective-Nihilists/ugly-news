// The story list for one filter and set of groups. Loads pages of 40 and keeps
// the session list stable: nothing leaves the list while reading, even once
// marked read. A filter or group change starts a new list; turning a site off
// takes its stories out.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, useUserId, type PrepareState } from './api';
import { createUserOutbox, safeStorage, type Outbox } from './outbox';
import {
  appendPage,
  dropSites as dropSitesState,
  emptyStories,
  mergePrepared as mergePreparedState,
  setRead,
  setSaved,
  storiesTotal,
  STORIES_PAGE_SIZE,
  type StoriesState,
} from './storiesState';

export type StoryFilter = 'unread' | 'read' | 'saved';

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
  markRead: (ids: string[]) => void;
  markUnread: (id: string) => void;
  toggleSave: (id: string, outside?: SaveOutside) => void;
  mergePrepared: (states: PrepareState[]) => void;
  /** Takes out these sites' stories, except those in `keep`. */
  dropSites: (siteIds: ReadonlySet<string>, keep: ReadonlySet<string>) => void;
}

export function useStories(
  filter: StoryFilter,
  groupIds: string[],
): UseStories {
  const api = useReaderApi();
  const userId = useUserId();
  const signedIn = userId !== null;
  // `rebuild` bumps the generation, so the same filter can start a new list.
  const [generation, setGeneration] = useState(0);
  const key = `${filter}|${[...groupIds].sort().join(',')}#${generation}`;

  const [state, setState] = useState<StoriesState>(() => emptyStories(key));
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

  return {
    list: state.list,
    unreadCount: state.unreadCount,
    total: storiesTotal(state),
    loading,
    error,
    done: state.done,
    loadMore,
    rebuild,
    markRead,
    markUnread,
    toggleSave,
    mergePrepared,
    dropSites,
  };
}
