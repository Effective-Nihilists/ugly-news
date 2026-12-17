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
  emailSend,
  getAppContext,
  onInboundEmail,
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
import { receiveNewsletter } from './reader/newsletter';
import { resolveUserEmail } from './reader/userEmail';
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

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Newsletter issues by email (shared/inboundEmail.ts). Sign-up mail goes on to
// the owner (the first id in the ADMIN_USER_IDS secret), who confirms by hand.
onInboundEmail(async (mail) => {
  await receiveNewsletter(
    {
      db: wdb(),
      now: Date.now(),
      forward: async (site, m) => {
        // A custom secret is on the Worker env, not mirrored to process.env.
        const env = getAppContext().env as Record<string, unknown> | null;
        const ids = env?.ADMIN_USER_IDS;
        const owner =
          typeof ids === 'string' ? ids.split(',')[0]?.trim() : undefined;
        const to = owner ? await resolveUserEmail(owner) : null;
        if (!owner || !to) {
          console.error(
            `[newsletter] no owner address to forward ${site.id} sign-up mail to`,
          );
          return;
        }
        await emailSend({
          userId: owner,
          to,
          transactional: true,
          subject: `[Ugly News newsletter] ${site.name}: ${m.subject}`,
          html:
            `<p>Sign-up mail for <b>${site.name}</b> arrived at ${m.to}` +
            ` from ${m.from}. Click its link to confirm the subscription.</p><hr>` +
            (m.html ?? `<pre>${escapeHtml(m.text ?? '')}</pre>`),
        });
      },
    },
    mail,
  );
});

export default app;
export { CollectionDO, SessionDO };
