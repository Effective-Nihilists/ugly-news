// Prepares the stories just ahead of the reader (pictures to WebP, articles for
// summary-only feeds) so they are ready by the time they are on screen.
import { useEffect, useRef } from 'react';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, type PrepareState } from './api';
import { nextToPrepare, stillPending } from './storiesState';

/** How long to wait before asking again about stories still being made. */
export const PREPARE_POLL_MS = 2_000;
/** How many times to ask again before giving up. */
export const PREPARE_POLL_TRIES = 5;

/**
 * Asks `readerPrepare` for the next 10 stories not yet requested from `index`
 * on, re-asks about pending ones every 2 s up to 5 times, and hands each answer
 * to `merge` (from `useStories`).
 */
export function usePrepareAhead(
  list: StoryCard[],
  index: number,
  merge: (states: PrepareState[]) => void,
): void {
  const api = useReaderApi();
  const requested = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const live = useRef(true);
  const firstId = list[0]?.id;
  const mergeRef = useRef(merge);
  mergeRef.current = merge;

  // Polls outlive list changes (each merge makes a new list); only leaving
  // the screen stops them.
  useEffect(() => {
    live.current = true;
    const pending = timers.current;
    return () => {
      live.current = false;
      for (const t of pending) clearTimeout(t);
      pending.clear();
    };
  }, []);

  // A new list (filter change) starts over.
  useEffect(() => {
    requested.current = new Set();
  }, [firstId]);

  useEffect(() => {
    const ids = nextToPrepare(list, index, requested.current);
    if (ids.length === 0) return;
    for (const id of ids) requested.current.add(id);

    const ask = (askIds: string[], triesLeft: number) => {
      api.prepare(askIds).then(
        (states) => {
          if (!live.current) return;
          mergeRef.current(states);
          const pending = stillPending(states);
          if (pending.length === 0 || triesLeft <= 0) return;
          const t = setTimeout(() => {
            timers.current.delete(t);
            ask(pending, triesLeft - 1);
          }, PREPARE_POLL_MS);
          timers.current.add(t);
        },
        (err: unknown) => {
          console.error('[reader] preparing stories failed', err);
        },
      );
    };
    ask(ids, PREPARE_POLL_TRIES);
  }, [api, list, index]);
}
