// What the reader does with stories (open, read, see original, save, less
// like this, skip), sent in batches for the ranked feed's taste
// (server/reader/engage.ts). Losing a few events costs a little learning, so
// they wait in memory only, unlike read marks (outbox.ts).
import { useCallback, useEffect, useRef } from 'react';
import type { z } from 'ugly-app/shared';
import type { EngageEventSchema } from '../../shared/reader/schemas';
import { useReaderApi, useUserId } from './api';

export type EngageEvent = z.infer<typeof EngageEventSchema>;
export type EngageKind = EngageEvent['k'];

/** How often waiting events are sent. */
export const ENGAGE_FLUSH_MS = 5_000;
/** A story open this long in the reader view counts as read. */
export const READ_AFTER_MS = 30_000;
/** The most events one readerEngage call takes. */
const ENGAGE_BATCH = 200;

export interface EngageQueue {
  add(e: EngageEvent): void;
  flush(): Promise<void>;
  dispose(): void;
}

function everyDefault(fn: () => void, ms: number): () => void {
  const id = setInterval(fn, ms);
  return () => {
    clearInterval(id);
  };
}

export function createEngageQueue(o: {
  send: (events: EngageEvent[]) => Promise<void>;
  every?: (fn: () => void, ms: number) => () => void;
}): EngageQueue {
  let waiting: EngageEvent[] = [];
  // Story and kind pairs already queued or sent: each counts once.
  const seen = new Set<string>();
  let sending: Promise<void> | null = null;
  const flush = (): Promise<void> => {
    if (sending) return sending;
    if (waiting.length === 0) return Promise.resolve();
    const batch = waiting.slice(0, ENGAGE_BATCH);
    waiting = waiting.slice(batch.length);
    sending = o
      .send(batch)
      .catch((err: unknown) => {
        console.warn('[reader] sending engagement failed', err);
        waiting = [...batch, ...waiting];
      })
      .finally(() => {
        sending = null;
      });
    return sending;
  };
  const stop = (o.every ?? everyDefault)(() => {
    void flush();
  }, ENGAGE_FLUSH_MS);
  return {
    add(e) {
      const key = `${e.s}|${e.k}`;
      if (seen.has(key)) return;
      seen.add(key);
      waiting.push(e);
    },
    flush,
    dispose: stop,
  };
}

/**
 * Records one event for the signed-in reader (nothing when signed out).
 * `b` is the ranked batch the story came in, when it did.
 */
export type Engage = (s: string, k: EngageKind, b?: number) => void;

// One queue per tab for the signed-in reader, shared by every component that
// records events, so "once per story and kind" holds across them.
let shared: { userId: string; q: EngageQueue; users: number } | null = null;

function acquire(
  userId: string,
  send: (events: EngageEvent[]) => Promise<void>,
): EngageQueue {
  if (shared && shared.userId !== userId) {
    void shared.q.flush();
    shared.q.dispose();
    shared = null;
  }
  shared ??= { userId, q: createEngageQueue({ send }), users: 0 };
  shared.users++;
  return shared.q;
}

function release(q: EngageQueue): void {
  if (shared?.q !== q) return;
  shared.users--;
  if (shared.users > 0) return;
  void q.flush();
  q.dispose();
  shared = null;
}

export function useEngage(): Engage {
  const api = useReaderApi();
  const userId = useUserId();
  const queue = useRef<EngageQueue | null>(null);
  useEffect(() => {
    if (!userId) return;
    const q = acquire(userId, (events) => api.engage(events));
    queue.current = q;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void q.flush();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      if (queue.current === q) queue.current = null;
      release(q);
    };
  }, [api, userId]);
  return useCallback((s, k, b) => {
    queue.current?.add({ s, k, at: Date.now(), ...(b ? { b } : {}) });
  }, []);
}
