import type { DBObject, TypedDB } from 'ugly-app/shared';

// A loosely-typed handle to the app database for the reader modules. Using this
// (instead of `app.db` directly inside the createApp() handler literal) avoids
// a TypeScript self-reference cycle in `const app = createApp(...)`.
export type ReaderDb = TypedDB<Record<string, DBObject>>;

let _db: ReaderDb | null = null;

export function setReaderDb(db: ReaderDb): void {
  _db = db;
}

export function readerDb(): ReaderDb {
  if (!_db) throw new Error('[reader] db accessed before setOnAfterStart');
  return _db;
}

// Route-checked push injection. The blessed `app.pushSend({ page, query })`
// lives on the app instance, which the reader modules can't reach directly (same
// self-reference cycle as the db above), so both entries inject a bound
// `app.pushSend` here and callers use readerPush() at send time.
export type ReaderPush = (input: {
  targetUserId: string;
  title: string;
  body: string;
  page: string;
  query?: Record<string, string>;
  imageUrl?: string;
}) => Promise<{ sent: boolean }>;

let _push: ReaderPush | null = null;

export function setReaderPush(fn: ReaderPush): void {
  _push = fn;
}

export function readerPush(): ReaderPush {
  if (!_push)
    throw new Error(
      '[reader] push accessed before startup — setReaderPush() must run',
    );
  return _push;
}
