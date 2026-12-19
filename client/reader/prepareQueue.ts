// One queue for every readerPrepare call a screen makes. Each swipe used to
// start its own poll loop (2 s, 2 s, 2 s, ...), so a quick run through ten
// stories sent over 100 calls a minute and hit the endpoint's 60/min limit;
// the failed call then dropped its stories for good (errors 2026-12-19).
// Here one call is in flight at a time, calls are spaced MIN_GAP_MS apart, a
// call carries new stories first and then those due a re-ask, and a failed
// call keeps its stories and tries again after FAILURE_BACKOFF_MS.
import type { PrepareState } from './api';
import { stillPending } from './storiesState';

/** Ids per readerPrepare call (the server's PREPARE_MAX_IDS). */
export const PREPARE_BATCH = 12;
/** Least time between two calls: at most 30 a minute, half the limit. */
export const PREPARE_MIN_GAP_MS = 2_000;
/** Wait after a failed call (a rate limit or a dropped socket). */
export const PREPARE_FAILURE_BACKOFF_MS = 15_000;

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

export interface PrepareQueueDeps {
  prepare: (ids: string[]) => Promise<PrepareState[]>;
  onStates: (states: PrepareState[]) => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  onError?: (err: unknown) => void;
}

interface Entry {
  /** Re-asks made so far; the next wait is PREPARE_POLL_DELAYS_MS[attempt]. */
  attempt: number;
  /** When this story is next due; 0 for a story never asked about. */
  dueAt: number;
}

export class PrepareQueue {
  private entries = new Map<string, Entry>();
  private inFlight = false;
  private lastCallAt = -Infinity;
  private blockedUntil = 0;
  private timer: unknown = null;
  private stopped = false;

  constructor(private deps: PrepareQueueDeps) {}

  /** Stories to prepare. Ones already queued keep their place. */
  add(ids: string[]): void {
    for (const id of ids)
      if (!this.entries.has(id)) this.entries.set(id, { attempt: 0, dueAt: 0 });
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.entries.clear();
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  /** Stories waiting, for tests. */
  get size(): number {
    return this.entries.size;
  }

  private nextDue(): number | null {
    let min: number | null = null;
    for (const e of this.entries.values())
      if (min === null || e.dueAt < min) min = e.dueAt;
    return min;
  }

  private schedule(): void {
    if (this.stopped || this.inFlight) return;
    const due = this.nextDue();
    if (due === null) return;
    const at = Math.max(
      due,
      this.lastCallAt + PREPARE_MIN_GAP_MS,
      this.blockedUntil,
    );
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = this.deps.setTimer(
      () => {
        this.timer = null;
        this.send();
      },
      Math.max(0, at - this.deps.now()),
    );
  }

  private send(): void {
    if (this.stopped || this.inFlight) return;
    const now = this.deps.now();
    // New stories first, then those whose re-ask is oldest.
    const ids = [...this.entries]
      .filter(([, e]) => e.dueAt <= now)
      .sort((a, b) => a[1].dueAt - b[1].dueAt)
      .slice(0, PREPARE_BATCH)
      .map(([id]) => id);
    if (ids.length === 0) {
      this.schedule();
      return;
    }
    this.inFlight = true;
    this.lastCallAt = now;
    this.deps.prepare(ids).then(
      (states) => {
        this.inFlight = false;
        if (this.stopped) return;
        const pending = new Set(stillPending(states));
        const t = this.deps.now();
        for (const id of ids) {
          const e = this.entries.get(id);
          if (!e) continue;
          const wait = PREPARE_POLL_DELAYS_MS[e.attempt];
          if (!pending.has(id) || wait === undefined) {
            this.entries.delete(id);
          } else {
            e.attempt += 1;
            e.dueAt = t + wait;
          }
        }
        this.deps.onStates(states);
        this.schedule();
      },
      (err: unknown) => {
        this.inFlight = false;
        if (this.stopped) return;
        this.deps.onError?.(err);
        this.blockedUntil = this.deps.now() + PREPARE_FAILURE_BACKOFF_MS;
        this.schedule();
      },
    );
  }
}
