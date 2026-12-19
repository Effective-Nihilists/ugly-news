import { describe, expect, it } from 'vitest';
import type { PrepareState } from '../../../client/reader/api';
import {
  PREPARE_BATCH,
  PREPARE_FAILURE_BACKOFF_MS,
  PREPARE_MIN_GAP_MS,
  PrepareQueue,
} from '../../../client/reader/prepareQueue';

/** A fake clock that runs timers in order. */
function harness(answer: (ids: string[]) => PrepareState[] | Error) {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const calls: { at: number; ids: string[] }[] = [];
  const q = new PrepareQueue({
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    prepare: (ids) => {
      calls.push({ at: now, ids });
      const a = answer(ids);
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    },
    onStates: () => undefined,
  });
  async function runUntil(t: number) {
    for (;;) {
      await Promise.resolve();
      await Promise.resolve();
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > t) break;
      timers.shift();
      now = next.at;
      next.fn();
    }
    now = t;
  }
  return { q, calls, runUntil, advance: (ms: number) => (now += ms) };
}

const pending = (ids: string[]): PrepareState[] =>
  ids.map((id) => ({ id, imageState: 'pending' }) as PrepareState);
const ready = (ids: string[]): PrepareState[] =>
  ids.map((id) => ({ id, imageState: 'ready' }) as PrepareState);

describe('PrepareQueue', () => {
  it('stays under the endpoint limit while the reader swipes fast', async () => {
    const h = harness(pending);
    // A swipe every 300 ms for a minute, each adding one new story.
    for (let i = 0; i < 200; i++) {
      h.q.add([`s${i}`]);
      await h.runUntil((i + 1) * 300);
    }
    await h.runUntil(60_000);
    const inFirstMinute = h.calls.filter((c) => c.at < 60_000).length;
    expect(inFirstMinute).toBeLessThanOrEqual(60_000 / PREPARE_MIN_GAP_MS + 1);
    for (const c of h.calls)
      expect(c.ids.length).toBeLessThanOrEqual(PREPARE_BATCH);
  });

  it('drops a story once it is ready', async () => {
    const h = harness(ready);
    h.q.add(['a', 'b']);
    await h.runUntil(10_000);
    expect(h.calls).toHaveLength(1);
    expect(h.q.size).toBe(0);
  });

  it('keeps stories after a failed call and retries after the backoff', async () => {
    let fail = true;
    const h = harness((ids) => (fail ? new Error('[RateLimit]') : ready(ids)));
    h.q.add(['a']);
    await h.runUntil(1);
    expect(h.calls).toHaveLength(1);
    fail = false;
    await h.runUntil(PREPARE_FAILURE_BACKOFF_MS - 10);
    expect(h.calls).toHaveLength(1);
    await h.runUntil(PREPARE_FAILURE_BACKOFF_MS + 10);
    expect(h.calls).toHaveLength(2);
    expect(h.q.size).toBe(0);
  });

  it('gives up on a story after the last re-ask', async () => {
    const h = harness(pending);
    h.q.add(['a']);
    await h.runUntil(10 * 60_000);
    expect(h.q.size).toBe(0);
  });
});
