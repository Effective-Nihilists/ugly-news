// Read marks waiting to reach the server. Each op is written to storage the
// moment it is added, so closing the app right after a swipe loses nothing; the
// next load sends it. Ops leave storage only after the server accepted them.
//
// Storage is the shared truth: every tab of this browser re-reads it before
// each change, and a flush removes only the entries it sent (by entry id), so
// tabs never overwrite each other's queued ops. Ops are kept per user
// (`reader-outbox:<userId>`) and an outbox only ever sends its own user's.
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
  /** From `outboxKey(userId)`. */
  key: string;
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

const StoredEntrySchema = z.object({ id: z.string(), op: MarkOpSchema });
const StoredEntriesSchema = z.array(StoredEntrySchema);
type StoredEntry = z.infer<typeof StoredEntrySchema>;

/** The storage key for one user's waiting ops. */
export function outboxKey(userId: string): string {
  return `reader-outbox:${userId}`;
}

function readEntries(storage: Storage, key: string): StoredEntry[] {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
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
  const ok = StoredEntriesSchema.safeParse(parsed);
  return ok.success ? ok.data : [];
}

/** The ops waiting under `key`, oldest first. */
export function pendingOps(storage: Storage, key: string): MarkOp[] {
  return readEntries(storage, key).map((e) => e.op);
}

let idCounter = 0;
function newEntryId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  idCounter++;
  return `${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2)}`;
}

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
  // Never throws; falls back to memory if the real storage refuses.
  const storage = safeStorage(() => o.storage);
  const read = () => readEntries(storage, o.key);
  const write = (entries: StoredEntry[]) => {
    storage.setItem(o.key, JSON.stringify(entries));
  };

  let disposed = false;
  let inFlight: Promise<void> | null = null;

  const sendAll = async (): Promise<void> => {
    while (!disposed) {
      const batch = read().slice(0, OUTBOX_BATCH);
      if (batch.length === 0) return;
      try {
        await o.send(batch.map((e) => e.op));
      } catch {
        return; // Kept; the next flush retries.
      }
      // Re-read: other tabs may have added (or sent) entries meanwhile.
      const sent = new Set(batch.map((e) => e.id));
      write(read().filter((e) => !sent.has(e.id)));
    }
  };

  const flush = (): Promise<void> => {
    if (disposed) return Promise.resolve();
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

  // On load: send whatever an earlier session of this user left behind.
  if (read().length > 0) void flush();

  return {
    add(op) {
      write([...read(), { id: newEntryId(), op }]);
    },
    flush,
    dispose() {
      disposed = true;
      stopTimer();
      visibility?.target.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

export interface UserOutboxOptions {
  storage: Storage;
  timers?: OutboxTimers;
  visibility?: OutboxVisibility | null;
}

export interface UserOutbox {
  /**
   * The outbox of the signed-in user, or null when signed out. A different
   * user (or sign-out) disposes the previous outbox first, so its timer stops
   * and its ops stay stored, waiting for that user. Marks made signed out are
   * never queued, so they never upload after a sign-in.
   */
  forUser(
    userId: string | null,
    send: (ops: MarkOp[]) => Promise<void>,
  ): Outbox | null;
}

export function createUserOutbox(o: UserOutboxOptions): UserOutbox {
  type Send = (ops: MarkOp[]) => Promise<void>;
  let current: { userId: string; box: Outbox; holder: { send: Send } } | null =
    null;
  return {
    forUser(userId, send) {
      if (current?.userId === userId) {
        current.holder.send = send;
        return current.box;
      }
      current?.box.dispose();
      current = null;
      if (!userId) return null;
      const holder = { send };
      const box = createOutbox({
        send: (ops) => holder.send(ops),
        storage: o.storage,
        key: outboxKey(userId),
        ...(o.timers ? { timers: o.timers } : {}),
        ...(o.visibility !== undefined ? { visibility: o.visibility } : {}),
      });
      current = { userId, box, holder };
      return box;
    },
  };
}
