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
} from 'ugly-app/server/adapter/workers';
import { messages, requests } from '../shared/api';
import { collections } from '../shared/collections';
import { cronTasks } from '../shared/cron';
import { setReaderPush } from './reader/db';
import { d1Migrations } from './migrations-d1';

const app = createWorkersApp({ requests, messages }, {}, collections, (cfg) => {
  cfg.setWorkers(cronTasks, {});
  cfg.setD1Migrations(d1Migrations);
});

// Route-checked push binding for readerPush() on Workers, where there is no
// setOnAfterStart.
setReaderPush((input) =>
  app.pushSend(input as Parameters<typeof app.pushSend>[0]),
);

export default app;
export { CollectionDO, SessionDO };
