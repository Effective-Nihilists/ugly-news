// Prefs changes go to the server one request at a time. The server loads,
// applies and saves with no version check, so two requests in flight at once
// can each load the old prefs and the later save drops the earlier change.
// Changes made while a request is in flight wait, merged into the next one.
import type { PrefsOp } from '../../shared/reader/subscriptions';

/** Ops per readerPrefsSet call (the endpoint's limit). */
export const PREFS_OPS_PER_CALL = 200;

export interface PrefsQueue<R> {
  /** Resolves with the answer to the request that carried these ops. */
  submit: (ops: PrefsOp[]) => Promise<R>;
  /** True while a request is in flight or ops wait to be sent. */
  busy: () => boolean;
}

interface Waiting<R> {
  ops: PrefsOp[];
  resolve: (r: R) => void;
  reject: (e: unknown) => void;
}

export function createPrefsQueue<R>(
  send: (ops: PrefsOp[]) => Promise<R>,
): PrefsQueue<R> {
  let waiting: Waiting<R>[] = [];
  let inFlight = false;

  const next = (): void => {
    if (inFlight || waiting.length === 0) return;
    // Whole submissions only, up to the per-call limit (one oversized
    // submission goes alone and the endpoint rejects it).
    const take: Waiting<R>[] = [];
    let count = 0;
    while (waiting.length > 0) {
      const w = waiting[0]!;
      if (take.length > 0 && count + w.ops.length > PREFS_OPS_PER_CALL) break;
      take.push(w);
      count += w.ops.length;
      waiting = waiting.slice(1);
    }
    inFlight = true;
    send(take.flatMap((w) => w.ops)).then(
      (r) => {
        inFlight = false;
        for (const w of take) w.resolve(r);
        next();
      },
      (e: unknown) => {
        inFlight = false;
        for (const w of take) w.reject(e);
        next();
      },
    );
  };

  return {
    submit: (ops) =>
      new Promise<R>((resolve, reject) => {
        waiting.push({ ops, resolve, reject });
        next();
      }),
    busy: () => inFlight || waiting.length > 0,
  };
}
