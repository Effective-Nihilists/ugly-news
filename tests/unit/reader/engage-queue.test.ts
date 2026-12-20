import { describe, expect, it } from 'vitest';
import {
  createEngageQueue,
  ENGAGE_FLUSH_MS,
  type EngageEvent,
} from '../../../client/reader/engage';

function timers() {
  let fn: (() => void) | null = null;
  let stopped = false;
  return {
    every: (f: () => void, ms: number) => {
      expect(ms).toBe(ENGAGE_FLUSH_MS);
      fn = f;
      return () => {
        stopped = true;
      };
    },
    tick: () => fn?.(),
    stopped: () => stopped,
  };
}

describe('createEngageQueue', () => {
  it('sends waiting events in one call', async () => {
    const sent: EngageEvent[][] = [];
    const t = timers();
    const q = createEngageQueue({
      send: (e) => {
        sent.push(e);
        return Promise.resolve();
      },
      every: t.every,
    });
    q.add({ s: 'a', k: 'open', at: 1 });
    q.add({ s: 'b', k: 'read', at: 2, b: 1 });
    await q.flush();
    expect(sent).toEqual([
      [
        { s: 'a', k: 'open', at: 1 },
        { s: 'b', k: 'read', at: 2, b: 1 },
      ],
    ]);
    await q.flush();
    expect(sent).toHaveLength(1);
  });

  it('sends the same story and kind once', async () => {
    const sent: EngageEvent[][] = [];
    const q = createEngageQueue({
      send: (e) => {
        sent.push(e);
        return Promise.resolve();
      },
      every: timers().every,
    });
    q.add({ s: 'a', k: 'open', at: 1 });
    await q.flush();
    q.add({ s: 'a', k: 'open', at: 5 });
    await q.flush();
    expect(sent).toHaveLength(1);
  });

  it('keeps events after a failed send for the next flush', async () => {
    let fail = true;
    const sent: EngageEvent[][] = [];
    const q = createEngageQueue({
      send: (e) => {
        if (fail) return Promise.reject(new Error('offline'));
        sent.push(e);
        return Promise.resolve();
      },
      every: timers().every,
    });
    q.add({ s: 'a', k: 'save', at: 1 });
    await q.flush();
    fail = false;
    await q.flush();
    expect(sent).toEqual([[{ s: 'a', k: 'save', at: 1 }]]);
  });

  it('dispose stops the timer', () => {
    const t = timers();
    const q = createEngageQueue({
      send: () => Promise.resolve(),
      every: t.every,
    });
    q.dispose();
    expect(t.stopped()).toBe(true);
  });
});
