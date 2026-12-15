import { describe, expect, it, vi } from 'vitest';
import {
  createOutbox,
  createUserOutbox,
  memoryStorage,
  outboxKey,
  pendingOps,
  safeStorage,
  type OutboxTimers,
} from '../../../client/reader/outbox';
import type { MarkOp } from '../../../shared/reader/marks';

function fakeTimers(): OutboxTimers & {
  tick: () => void;
  count: () => number;
} {
  const fns = new Map<number, () => void>();
  let next = 1;
  return {
    every: (fn, ms) => {
      expect(ms).toBe(3_000);
      const id = next++;
      fns.set(id, fn);
      return () => {
        fns.delete(id);
      };
    },
    tick: () => {
      for (const fn of fns.values()) fn();
    },
    count: () => fns.size,
  };
}

const K = outboxKey('u1');
const op = (s: string, at = 1): MarkOp => ({ s, r: true, at });
const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

describe('outbox', () => {
  it('outbox survives a reload before flushing', async () => {
    const storage = memoryStorage();
    const first = createOutbox({
      send: vi.fn(() => new Promise<void>(() => undefined)),
      storage,
      key: K,
      timers: fakeTimers(),
    });
    first.add(op('a'));
    first.add(op('b'));
    first.dispose();

    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const second = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    await second.flush();
    expect(send).toHaveBeenCalledWith([op('a'), op('b')]);
    expect(pendingOps(storage, K)).toEqual([]);
  });

  it('flushes what a previous session left on load', async () => {
    const storage = memoryStorage();
    const earlier = createOutbox({
      send: () => new Promise<void>(() => undefined),
      storage,
      key: K,
      timers: fakeTimers(),
    });
    earlier.add(op('x'));
    earlier.dispose();
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    createOutbox({ send, storage, key: K, timers: fakeTimers() });
    await flushMicrotasks();
    expect(send).toHaveBeenCalledWith([op('x')]);
  });

  it('outbox keeps ops when send fails', async () => {
    const storage = memoryStorage();
    const send = vi.fn((_ops: MarkOp[]) =>
      Promise.reject(new Error('offline')),
    );
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    box.add(op('a'));
    await box.flush();
    expect(pendingOps(storage, K)).toEqual([op('a')]);
    send.mockImplementation(() => Promise.resolve());
    await box.flush();
    expect(pendingOps(storage, K)).toEqual([]);
  });

  it('keeps an op added while a send is in flight', async () => {
    const storage = memoryStorage();
    let resolveFirst: () => void = () => undefined;
    const send = vi.fn((_ops: MarkOp[]) =>
      send.mock.calls.length === 1
        ? new Promise<void>((r) => {
            resolveFirst = r;
          })
        : Promise.resolve(),
    );
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    box.add(op('a'));
    const flushing = box.flush();
    box.add(op('b'));
    expect(pendingOps(storage, K)).toEqual([op('a'), op('b')]);
    resolveFirst();
    await flushing;
    expect(send.mock.calls.map((c) => c[0])).toEqual([[op('a')], [op('b')]]);
    expect(pendingOps(storage, K)).toEqual([]);
  });

  it('flushes every 3 s and when the page is hidden', async () => {
    const storage = memoryStorage();
    const timers = fakeTimers();
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const visibility = new EventTarget();
    let hidden = false;
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers,
      visibility: { target: visibility, isHidden: () => hidden },
    });
    expect(timers.count()).toBe(1);
    box.add(op('a'));
    timers.tick();
    await flushMicrotasks();
    expect(send).toHaveBeenCalledTimes(1);

    box.add(op('b'));
    hidden = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await flushMicrotasks();
    expect(send).toHaveBeenLastCalledWith([op('b')]);

    box.dispose();
    expect(timers.count()).toBe(0);
  });

  it('sends at most 500 ops per request', async () => {
    const storage = memoryStorage();
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    for (let i = 0; i < 1200; i++) box.add(op(`s${i}`));
    await box.flush();
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([500, 500, 200]);
    expect(pendingOps(storage, K)).toEqual([]);
  });

  it('ignores garbage in storage instead of throwing', async () => {
    const storage = memoryStorage();
    storage.setItem(K, '{not json');
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    await box.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('falls back to memory when storage throws (private mode)', async () => {
    const broken: Storage = {
      length: 0,
      clear: () => {
        throw new Error('denied');
      },
      getItem: () => {
        throw new Error('denied');
      },
      key: () => null,
      removeItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const storage = safeStorage(() => broken);
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const box = createOutbox({
      send,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    expect(() => box.add(op('a'))).not.toThrow();
    await box.flush();
    expect(send).toHaveBeenCalledWith([op('a')]);
    expect(
      safeStorage(() => {
        throw new Error('no localStorage');
      }).getItem('x'),
    ).toBeNull();
  });

  it("two tabs on the same storage keep each other's unsent ops", async () => {
    const storage = memoryStorage();
    const sendA = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const sendB = vi.fn((_ops: MarkOp[]) => new Promise<void>(() => undefined));
    const tabA = createOutbox({
      send: sendA,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    const tabB = createOutbox({
      send: sendB,
      storage,
      key: K,
      timers: fakeTimers(),
    });
    tabA.add(op('a1'));
    tabB.add(op('b1'));
    tabA.add(op('a2'));
    tabB.add(op('b2'));
    expect(pendingOps(storage, K)).toEqual([
      op('a1'),
      op('b1'),
      op('a2'),
      op('b2'),
    ]);
    await tabA.flush();
    // Tab A sent everything it found; nothing it did not send was removed.
    expect(sendA.mock.calls.flatMap((c) => c[0])).toEqual([
      op('a1'),
      op('b1'),
      op('a2'),
      op('b2'),
    ]);
    expect(pendingOps(storage, K)).toEqual([]);

    // B's send never resolves, so ops added after A's flush stay stored.
    tabB.add(op('b3'));
    void tabB.flush();
    tabA.add(op('a3'));
    expect(pendingOps(storage, K)).toEqual([op('b3'), op('a3')]);
  });

  it('a tab flushing does not wipe an op another tab added mid-send', async () => {
    const storage = memoryStorage();
    let resolveA: () => void = () => undefined;
    const tabA = createOutbox({
      send: () =>
        new Promise<void>((r) => {
          resolveA = r;
        }),
      storage,
      key: K,
      timers: fakeTimers(),
    });
    const tabB = createOutbox({
      send: () => new Promise<void>(() => undefined),
      storage,
      key: K,
      timers: fakeTimers(),
    });
    tabA.add(op('a1'));
    const flushing = tabA.flush();
    tabB.add(op('b1'));
    resolveA();
    await flushMicrotasks();
    tabA.dispose();
    await Promise.race([flushing, flushMicrotasks()]);
    expect(pendingOps(storage, K)).toEqual([op('b1')]);
  });
});

describe('per-user outbox', () => {
  it("user B never sends user A's stored ops", async () => {
    const storage = memoryStorage();
    const timers = fakeTimers();
    const sent: { user: string; ops: MarkOp[] }[] = [];
    const boxes = createUserOutbox({ storage, timers, visibility: null });
    const asA = boxes.forUser('A', (ops) => {
      sent.push({ user: 'A', ops });
      return new Promise<void>(() => undefined);
    });
    asA!.add(op('a'));
    // A closes the app before the send lands; B signs in on the same browser.
    boxes.forUser(null, () => Promise.resolve());
    const asB = boxes.forUser('B', (ops) => {
      sent.push({ user: 'B', ops });
      return Promise.resolve();
    });
    asB!.add(op('b'));
    timers.tick();
    await asB!.flush();
    await flushMicrotasks();
    expect(sent.filter((x) => x.user === 'B').flatMap((x) => x.ops)).toEqual([
      op('b'),
    ]);
    // A's op is still waiting for A.
    expect(pendingOps(storage, outboxKey('A'))).toEqual([op('a')]);

    const sentByA: MarkOp[] = [];
    boxes.forUser('A', (ops) => {
      sentByA.push(...ops);
      return Promise.resolve();
    });
    await flushMicrotasks();
    expect(sentByA).toEqual([op('a')]);
  });

  it('sign-out stops the timer and gives no outbox', () => {
    const timers = fakeTimers();
    const boxes = createUserOutbox({
      storage: memoryStorage(),
      timers,
      visibility: null,
    });
    expect(boxes.forUser('A', () => Promise.resolve())).not.toBeNull();
    expect(timers.count()).toBe(1);
    expect(boxes.forUser(null, () => Promise.resolve())).toBeNull();
    expect(timers.count()).toBe(0);
  });

  it('switching user stops the old timer; the same user keeps one outbox', () => {
    const timers = fakeTimers();
    const boxes = createUserOutbox({
      storage: memoryStorage(),
      timers,
      visibility: null,
    });
    const a1 = boxes.forUser('A', () => Promise.resolve());
    const a2 = boxes.forUser('A', () => Promise.resolve());
    expect(a2).toBe(a1);
    boxes.forUser('B', () => Promise.resolve());
    expect(timers.count()).toBe(1);
  });
});
