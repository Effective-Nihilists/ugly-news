// The story list for one filter and set of groups. Loads pages of 40 and keeps
// the session list stable: nothing leaves the list while reading, even once
// marked read. A filter or group change starts a new list.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MarkOp } from '../../shared/reader/marks';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, useSignedIn, type PrepareState } from './api';
import { createOutbox, safeStorage, type Outbox } from './outbox';
import {
  appendPage,
  emptyStories,
  mergePrepared as mergePreparedState,
  setRead,
  setSaved,
  STORIES_PAGE_SIZE,
  type StoriesState,
} from './storiesState';

export type StoryFilter = 'unread' | 'read' | 'saved';

// One outbox per tab: every op lands in the same storage key, and two outboxes
// on it would send the same ops twice. The send target follows the latest api.
let sharedOutbox: Outbox | null = null;
let sharedSend: (ops: MarkOp[]) => Promise<void> = () =>
  Promise.reject(new Error('reader api not ready'));

function outboxFor(send: (ops: MarkOp[]) => Promise<void>): Outbox {
  sharedSend = send;
  sharedOutbox ??= createOutbox({
    send: (ops) => sharedSend(ops),
    storage: safeStorage(),
    key: 'reader-outbox',
  });
  return sharedOutbox;
}

export interface UseStories {
  list: StoryCard[];
  /** Null until the first page arrives. Show it with `formatUnreadCount`. */
  unreadCount: number | null;
  loading: boolean;
  error: boolean;
  done: boolean;
  loadMore(): void;
  markRead(ids: string[]): void;
  markUnread(id: string): void;
  toggleSave(id: string): void;
  mergePrepared(states: PrepareState[]): void;
}

export function useStories(
  filter: StoryFilter,
  groupIds: string[],
): UseStories {
  const api = useReaderApi();
  const signedIn = useSignedIn();
  const key = `${filter}|${[...groupIds].sort().join(',')}`;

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
    outboxRef.current = signedIn ? outboxFor((ops) => api.mark(ops)) : null;
  }, [api, signedIn]);

  const load = useCallback(
    (from: StoriesState) => {
      if (loadingRef.current || from.done) return;
      loadingRef.current = true;
      setLoading(true);
      setError(false);
      const forKey = from.key;
      api
        .stories({
          filter,
          groupIds: groupsRef.current,
          limit: STORIES_PAGE_SIZE,
          ...(from.cursor ? { cursor: from.cursor } : {}),
        })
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

  const loadMore = useCallback(() => {
    load(stateRef.current);
  }, [load]);

  const mark = useCallback((ids: string[], read: boolean) => {
    const at = Date.now();
    const flip = new Set(
      stateRef.current.list
        .filter((c) => ids.includes(c.id) && c.read !== read)
        .map((c) => c.id),
    );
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
    (id: string) => {
      if (!signedIn) return;
      const current = stateRef.current.list.find((c) => c.id === id);
      if (!current) return;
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

  return {
    list: state.list,
    unreadCount: state.unreadCount,
    loading,
    error,
    done: state.done,
    loadMore,
    markRead,
    markUnread,
    toggleSave,
    mergePrepared,
  };
}
