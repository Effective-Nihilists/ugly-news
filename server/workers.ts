/**
 * Cloudflare Workers entry — bundled by `ugly-app build:workers` into
 * dist/worker/worker.js and deployed via the Studio publish flow.
 *
 * The reader's request handlers and workers register here as they land.
 */
import {
  CollectionDO,
  SessionDO,
  createWorkersApp,
  getAppContext,
} from 'ugly-app/server/adapter/workers';
import { messages, requests } from '../shared/api';
import { collections } from '../shared/collections';
import { cronTasks } from '../shared/cron';
import { setReaderPush, type ReaderDb } from './reader/db';
import type { RequestHandlers } from 'ugly-app';
import { readerMark, readerSave } from './reader/marks';
import { readerPrefsGet, readerPrefsSet, readerSiteAdd } from './reader/prefs';
import { prepareDeps, readerPrepare } from './reader/prepare';
import {
  adapterDeps,
  readerMarkAllRead,
  readerStories,
  readerStory,
} from './reader/stories';
import { wasmCodec } from './reader/codec-wasm';
import { createReaderWorkers } from './reader/workers';
import { d1Migrations } from './migrations-d1';

// The request-scoped TypedDB: each Worker invocation binds the adapter and db
// to its own `env`, so there is no module singleton here.
function wdb(): ReaderDb {
  const db: ReaderDb | null = getAppContext().typedDb;
  if (!db) throw new Error('[reader/workers] typedDb not ready');
  return db;
}

const requestHandlers: Partial<RequestHandlers<typeof requests>> = {
  readerPrefsGet: (userId) => readerPrefsGet(wdb(), userId, Date.now()),
  readerPrefsSet: (userId, { ops }) => readerPrefsSet(wdb(), userId, ops),
  readerSiteAdd: (userId, { address, confirm }) =>
    readerSiteAdd(wdb(), userId, address, { confirm: confirm ?? false }),
  readerMark: (userId, { ops }) => readerMark(wdb(), userId, ops, Date.now()),
  readerSave: (userId, { storyId, saved }) =>
    readerSave(wdb(), userId, storyId, saved, Date.now()),
  readerStories: (userId, input) =>
    readerStories(adapterDeps(wdb()), userId, input),
  readerMarkAllRead: (userId, input) =>
    readerMarkAllRead(adapterDeps(wdb()), userId, input),
  readerStory: (userId, { storyId }) =>
    readerStory(adapterDeps(wdb()), userId, storyId),
  readerPrepare: (_userId, { storyIds }) =>
    readerPrepare(prepareDeps(wdb()), storyIds),
};

const app = createWorkersApp(
  { requests, messages },
  requestHandlers,
  collections,
  (cfg) => {
    cfg.setWorkers(cronTasks, createReaderWorkers(wdb, { codec: wasmCodec }));
    cfg.setD1Migrations(d1Migrations);
  },
);

// Route-checked push binding for readerPush() on Workers, where there is no
// setOnAfterStart.
setReaderPush((input) =>
  app.pushSend(input as Parameters<typeof app.pushSend>[0]),
);

export default app;
export { CollectionDO, SessionDO };
