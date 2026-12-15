import { describe, expect, it } from 'vitest';
import {
  createPrefsQueue,
  PREFS_OPS_PER_CALL,
} from '../../../client/reader/prefsQueue';
import { catalog } from '../../../shared/reader/catalog';
import {
  applyPrefsOp,
  emptyPrefs,
  type Prefs,
  type PrefsOp,
} from '../../../shared/reader/subscriptions';

/**
 * The server's readerPrefsSet as it races: load at the start, save when the
 * call ends, no version check. Calls end only when the test says so, in any
 * order.
 */
function racyServer() {
  let stored: Prefs = emptyPrefs();
  const calls: { ops: PrefsOp[]; finish: () => void }[] = [];
  const send = (ops: PrefsOp[]) =>
    new Promise<{ prefs: Prefs }>((resolve) => {
      const loaded = stored;
      calls.push({
        ops,
        finish: () => {
          stored = ops.reduce(
            (p, op) => applyPrefsOp(p, op, catalog.groupById),
            loaded,
          );
          resolve({ prefs: stored });
        },
      });
    });
  return { send, calls, stored: () => stored };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const [g1, g2, g3] = catalog.groups.map((g) => g.id);

describe('createPrefsQueue', () => {
  it('two quick toggles answered out of order both stick when serialised', async () => {
    const server = racyServer();
    const queue = createPrefsQueue(server.send);
    const a = queue.submit([{ op: 'subscribe', groupId: g1! }]);
    const b = queue.submit([{ op: 'subscribe', groupId: g2! }]);
    const c = queue.submit([{ op: 'onboarded' }]);
    // One request in flight; the other two wait.
    expect(server.calls).toHaveLength(1);
    expect(queue.busy()).toBe(true);
    server.calls[0]!.finish();
    await a;
    await flush();
    // The waiting changes went together in one request.
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]!.ops).toEqual([
      { op: 'subscribe', groupId: g2 },
      { op: 'onboarded' },
    ]);
    server.calls[1]!.finish();
    const [rb, rc] = await Promise.all([b, c]);
    expect(rb).toBe(rc);
    expect(queue.busy()).toBe(false);
    expect(server.stored().groups).toEqual(expect.arrayContaining([g1, g2]));
    expect(server.stored().onboarded).toBe(true);
  });

  it('without the queue the same race loses a change (the bug it fixes)', async () => {
    const server = racyServer();
    const a = server.send([{ op: 'subscribe', groupId: g1! }]);
    const b = server.send([{ op: 'subscribe', groupId: g2! }]);
    server.calls[1]!.finish();
    server.calls[0]!.finish();
    await Promise.all([a, b]);
    expect(server.stored().groups).not.toContain(g2);
  });

  it('a failed request rejects only its own callers and the queue moves on', async () => {
    let n = 0;
    const sent: PrefsOp[][] = [];
    const queue = createPrefsQueue((ops: PrefsOp[]) => {
      sent.push(ops);
      n += 1;
      return n === 1
        ? Promise.reject(new Error('offline'))
        : Promise.resolve('ok');
    });
    const a = queue.submit([{ op: 'subscribe', groupId: g1! }]);
    const b = queue.submit([{ op: 'subscribe', groupId: g3! }]);
    await expect(a).rejects.toThrow('offline');
    await expect(b).resolves.toBe('ok');
    expect(sent).toHaveLength(2);
    expect(queue.busy()).toBe(false);
  });

  it(`never sends more than ${PREFS_OPS_PER_CALL} ops in one request`, async () => {
    const sizes: number[] = [];
    const queue = createPrefsQueue((ops: PrefsOp[]) => {
      sizes.push(ops.length);
      return Promise.resolve(null);
    });
    const many = (k: number): PrefsOp[] =>
      Array.from({ length: k }, () => ({ op: 'onboarded' as const }));
    const first = queue.submit(many(1));
    const rest = [queue.submit(many(150)), queue.submit(many(100))];
    await Promise.all([first, ...rest]);
    expect(sizes).toEqual([1, 150, 100]);
  });
});
