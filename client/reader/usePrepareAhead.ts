// Prepares the stories just ahead of the reader (pictures to WebP, articles for
// summary-only feeds) so they are ready by the time they are on screen.
import { useEffect, useRef } from 'react';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, type PrepareState } from './api';
import { PrepareQueue } from './prepareQueue';
import { nextToPrepare } from './storiesState';

export { PREPARE_POLL_DELAYS_MS } from './prepareQueue';

/**
 * Queues the next 10 stories not yet requested from `index` on. One
 * PrepareQueue per screen makes the calls, re-asks about pending stories and
 * hands each answer to `merge` (from `useStories`).
 */
export function usePrepareAhead(
  list: StoryCard[],
  index: number,
  merge: (states: PrepareState[]) => void,
): void {
  const api = useReaderApi();
  const requested = useRef(new Set<string>());
  const queue = useRef<PrepareQueue | null>(null);
  const firstId = list[0]?.id;
  const mergeRef = useRef(merge);
  mergeRef.current = merge;

  // The queue outlives list changes (each merge makes a new list); only
  // leaving the screen stops it.
  useEffect(() => {
    const q = new PrepareQueue({
      prepare: (ids) => api.prepare(ids),
      onStates: (states) => {
        mergeRef.current(states);
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => {
        clearTimeout(t as ReturnType<typeof setTimeout>);
      },
      onError: (err) => {
        console.warn('[reader] preparing stories failed', err);
      },
    });
    queue.current = q;
    return () => {
      q.stop();
      queue.current = null;
      requested.current = new Set();
    };
  }, [api]);

  // A new list (filter change) starts over.
  useEffect(() => {
    requested.current = new Set();
  }, [firstId]);

  useEffect(() => {
    const ids = nextToPrepare(list, index, requested.current);
    if (ids.length === 0) return;
    for (const id of ids) requested.current.add(id);
    queue.current?.add(ids);
  }, [list, index]);
}
