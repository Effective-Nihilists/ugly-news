import { describe, expect, it, vi } from 'vitest';
import {
  createOutbox,
  memoryStorage,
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

const op = (s: string, at = 1): MarkOp => ({ s, r: true, at });
const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

describe('outbox', () => {
  it('outbox survives a reload before flushing', async () => {
    const storage = memoryStorage();
    const first = createOutbox({
      send: vi.fn(() => new Promise<void>(() => undefined)),
      storage,
      key: 'reader-outbox',
      timers: fakeTimers(),
    });
    first.add(op('a'));
    first.add(op('b'));
    first.dispose();

    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const second = createOutbox({
      send,
      storage,
      key: 'reader-outbox',
      timers: fakeTimers(),
    });
    await second.flush();
    expect(send).toHaveBeenCalledWith([op('a'), op('b')]);
    expect(storage.getItem('reader-outbox')).toBe('[]');
  });

  it('flushes what a previous session left on load', async () => {
    const storage = memoryStorage();
    storage.setItem('reader-outbox', JSON.stringify([op('x')]));
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    createOutbox({ send, storage, key: 'reader-outbox', timers: fakeTimers() });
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
      key: 'reader-outbox',
      timers: fakeTimers(),
    });
    box.add(op('a'));
    await box.flush();
    expect(JSON.parse(storage.getItem('reader-outbox') ?? '')).toEqual([
      op('a'),
    ]);
    send.mockImplementation(() => Promise.resolve());
    await box.flush();
    expect(storage.getItem('reader-outbox')).toBe('[]');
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
      key: 'reader-outbox',
      timers: fakeTimers(),
    });
    box.add(op('a'));
    const flushing = box.flush();
    box.add(op('b'));
    expect(JSON.parse(storage.getItem('reader-outbox') ?? '')).toEqual([
      op('a'),
      op('b'),
    ]);
    resolveFirst();
    await flushing;
    expect(send.mock.calls.map((c) => c[0])).toEqual([[op('a')], [op('b')]]);
    expect(storage.getItem('reader-outbox')).toBe('[]');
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
      key: 'reader-outbox',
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
      key: 'reader-outbox',
      timers: fakeTimers(),
    });
    for (let i = 0; i < 1200; i++) box.add(op(`s${i}`));
    await box.flush();
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([500, 500, 200]);
    expect(storage.getItem('reader-outbox')).toBe('[]');
  });

  it('ignores garbage in storage instead of throwing', async () => {
    const storage = memoryStorage();
    storage.setItem('reader-outbox', '{not json');
    const send = vi.fn((_ops: MarkOp[]) => Promise.resolve());
    const box = createOutbox({
      send,
      storage,
      key: 'reader-outbox',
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
      key: 'reader-outbox',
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
});
