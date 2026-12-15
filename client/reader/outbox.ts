// Read marks waiting to reach the server. Each op is written to storage the
// moment it is added, so closing the app right after a swipe loses nothing; the
// next load sends it. Ops leave storage only after the server accepted them.
import { z } from 'ugly-app/shared';
import type { MarkOp } from '../../shared/reader/marks';
import { MarkOpSchema } from '../../shared/reader/schemas';

/** How often waiting ops are sent. */
export const OUTBOX_FLUSH_MS = 3_000;
/** The most ops one `readerMark` call accepts. */
export const OUTBOX_BATCH = 500;

export interface OutboxTimers {
  /** Calls `fn` every `ms` until the returned stop function runs. */
  every(fn: () => void, ms: number): () => void;
}

export interface OutboxVisibility {
  target: EventTarget;
  isHidden(): boolean;
}

export interface OutboxOptions {
  send: (ops: MarkOp[]) => Promise<void>;
  storage: Storage;
  key: 'reader-outbox';
  /** Defaults to the global timers. */
  timers?: OutboxTimers;
  /** Defaults to `document` when there is one. */
  visibility?: OutboxVisibility | null;
}

export interface Outbox {
  add(op: MarkOp): void;
  flush(): Promise<void>;
  /** Stops the timer and the visibility listener. Waiting ops stay stored. */
  dispose(): void;
}

const StoredOpsSchema = z.array(MarkOpSchema);

/** A Storage kept in memory, for tests and when localStorage is unavailable. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (k) => items.get(k) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (k) => {
      items.delete(k);
    },
    setItem: (k, v) => {
      items.set(k, v);
    },
  };
}

/**
 * The browser's storage, or memory when it is missing or throws (private mode,
 * full quota, blocked cookies). Never throws.
 */
export function safeStorage(
  get: () => Storage = () => window.localStorage,
): Storage {
  const memory = memoryStorage();
  let real: Storage | null;
  try {
    real = get();
  } catch {
    real = null;
  }
  const attempt = <T>(fn: (s: Storage) => T, fallback: () => T): T => {
    if (!real) return fallback();
    try {
      return fn(real);
    } catch {
      real = null;
      return fallback();
    }
  };
  return {
    get length() {
      return attempt(
        (s) => s.length,
        () => memory.length,
      );
    },
    clear: () => {
      attempt(
        (s) => {
          s.clear();
        },
        () => {
          memory.clear();
        },
      );
    },
    getItem: (k) =>
      attempt(
        (s) => s.getItem(k),
        () => memory.getItem(k),
      ),
    key: (i) =>
      attempt(
        (s) => s.key(i),
        () => memory.key(i),
      ),
    removeItem: (k) => {
      attempt(
        (s) => {
          s.removeItem(k);
        },
        () => {
          memory.removeItem(k);
        },
      );
    },
    setItem: (k, v) => {
      // Mirror into memory so a later failure still has the latest value.
      memory.setItem(k, v);
      attempt(
        (s) => {
          s.setItem(k, v);
        },
        () => undefined,
      );
    },
  };
}

function defaultVisibility(): OutboxVisibility | null {
  if (typeof document === 'undefined') return null;
  return {
    target: document,
    isHidden: () => document.visibilityState === 'hidden',
  };
}

const globalTimers: OutboxTimers = {
  every: (fn, ms) => {
    const id = setInterval(fn, ms);
    return () => {
      clearInterval(id);
    };
  },
};

export function createOutbox(o: OutboxOptions): Outbox {
  const timers = o.timers ?? globalTimers;
  const visibility =
    o.visibility === undefined ? defaultVisibility() : o.visibility;

  const read = (): MarkOp[] => {
    let raw: string | null;
    try {
      raw = o.storage.getItem(o.key);
    } catch {
      return [];
    }
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    const ok = StoredOpsSchema.safeParse(parsed);
    return ok.success ? ok.data : [];
  };

  let ops: MarkOp[] = read();
  const write = () => {
    try {
      o.storage.setItem(o.key, JSON.stringify(ops));
    } catch {
      // Storage refused (quota, private mode): ops stay in memory.
    }
  };

  let inFlight: Promise<void> | null = null;

  const sendAll = async (): Promise<void> => {
    while (ops.length > 0) {
      const batch = ops.slice(0, OUTBOX_BATCH);
      try {
        await o.send(batch);
      } catch {
        return; // Kept; the next flush retries.
      }
      // Ops are only ever appended, so the sent ones are still at the front.
      ops = ops.slice(batch.length);
      write();
    }
  };

  const flush = (): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = sendAll().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const stopTimer = timers.every(() => {
    void flush();
  }, OUTBOX_FLUSH_MS);

  const onVisibility = () => {
    if (visibility?.isHidden()) void flush();
  };
  visibility?.target.addEventListener('visibilitychange', onVisibility);

  // On load: send whatever an earlier session left behind.
  if (ops.length > 0) void flush();

  return {
    add(op) {
      ops = [...ops, op];
      write();
    },
    flush,
    dispose() {
      stopTimer();
      visibility?.target.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
