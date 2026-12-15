// Prepares the stories just ahead of the reader (pictures to WebP, articles for
// summary-only feeds) so they are ready by the time they are on screen.
import { useEffect, useRef } from 'react';
import type { StoryCard } from '../../shared/reader/types';
import { useReaderApi, type PrepareState } from './api';
import { nextToPrepare, stillPending } from './storiesState';

/**
 * The waits before each re-ask about stories still being made: quick at first
 * (a quiet queue answers in seconds), then every 15 s, about 2.5 minutes in
 * all. On Workers a preparation job can wait behind the feed batch running
 * when it was queued (up to about a minute) plus the other stories queued
 * before it. Past the server's 2-minute retry window a re-ask also queues a
 * story whose job was lost.
 */
export const PREPARE_POLL_DELAYS_MS: readonly number[] = [
  2_000, 2_000, 2_000, 3_000, 3_000, 5_000, 5_000, 8_000, 10_000, 15_000,
  15_000, 15_000, 15_000, 15_000, 15_000, 15_000,
];

/**
 * Asks `readerPrepare` for the next 10 stories not yet requested from `index`
 * on, re-asks about pending ones on the PREPARE_POLL_DELAYS_MS schedule, and
 * hands each answer to `merge` (from `useStories`).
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

    const ask = (askIds: string[], attempt: number) => {
      api.prepare(askIds).then(
        (states) => {
          if (!live.current) return;
          mergeRef.current(states);
          const pending = stillPending(states);
          const wait = PREPARE_POLL_DELAYS_MS[attempt];
          if (pending.length === 0 || wait === undefined) return;
          const t = setTimeout(() => {
            timers.current.delete(t);
            ask(pending, attempt + 1);
          }, wait);
          timers.current.add(t);
        },
        (err: unknown) => {
          console.error('[reader] preparing stories failed', err);
        },
      );
    };
    ask(ids, 0);
  }, [api, list, index]);
}
