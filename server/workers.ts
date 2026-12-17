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
import {
  ensureNewsletters,
  listNewsletters,
  openConfirmLink,
  receiveNewsletter,
} from './reader/newsletter';
import { readEmailWithAi } from './reader/newsletterAi';
import {
  isOwner,
  logInboxMail,
  readerInbox,
  readerInboxMail,
} from './reader/inbox';
import { catalog } from '../shared/reader/catalog';
import { resolveUserEmail } from './reader/userEmail';
import { d1Migrations } from './migrations-d1';

// The request-scoped TypedDB: each Worker invocation binds the adapter and db
// to its own `env`, so there is no module singleton here.
function wdb(): ReaderDb {
  const db: ReaderDb | null = getAppContext().typedDb;
  if (!db) throw new Error('[reader/workers] typedDb not ready');
  return db;
}

/** Runs after the newsletters are in the catalog (they come from the db). */
async function withNewsletters<T>(run: () => Promise<T>): Promise<T> {
  await ensureNewsletters(wdb());
  return run();
}

/** The signed-in user is an owner (the ADMIN_USER_IDS secret). */
function owner(userId: string): boolean {
  // A custom secret is on the Worker env, not mirrored to process.env.
  const env = getAppContext().env as Record<string, unknown> | null;
  return isOwner(userId, env?.ADMIN_USER_IDS);
}

const requestHandlers: Partial<RequestHandlers<typeof requests>> = {
  readerInbox: (userId) =>
    withNewsletters(() =>
      readerInbox(
        wdb(),
        owner(userId),
        (id) => catalog.siteById.get(id)?.name ?? null,
      ),
    ),
  readerInboxMail: (userId, { id }) =>
    readerInboxMail(wdb(), owner(userId), id),
  readerNewsletters: () =>
    withNewsletters(() => Promise.resolve({ newsletters: listNewsletters() })),
  readerPrefsGet: (userId) =>
    withNewsletters(() => readerPrefsGet(wdb(), userId, Date.now())),
  readerPrefsSet: (userId, { ops }) =>
    withNewsletters(() => readerPrefsSet(wdb(), userId, ops)),
  readerSiteAdd: (userId, { address, confirm }) =>
    readerSiteAdd(wdb(), userId, address, { confirm: confirm ?? false }),
  readerMark: (userId, { ops }) => readerMark(wdb(), userId, ops, Date.now()),
  readerSave: (userId, { storyId, saved }) =>
    readerSave(wdb(), userId, storyId, saved, Date.now()),
  readerStories: (userId, input) =>
    withNewsletters(() => readerStories(adapterDeps(wdb()), userId, input)),
  readerMarkAllRead: (userId, input) =>
    withNewsletters(() => readerMarkAllRead(adapterDeps(wdb()), userId, input)),
  readerStory: (userId, { storyId }) =>
    withNewsletters(() => readerStory(adapterDeps(wdb()), userId, storyId)),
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

// Newsletter issues by email, all to inbox@news.ugly.bot
// (shared/inboundEmail.ts). Sign-up mail is confirmed here, and a copy goes to
// the owner (the first id in the ADMIN_USER_IDS secret) with the outcome.
onInboundEmail(async (mail) => {
  const now = Date.now();
  let result: Parameters<typeof logInboxMail>[2];
  try {
    result = await receiveNewsletter(
      {
        db: wdb(),
        now,
        confirm: (url) => openConfirmLink(url),
        read: readEmailWithAi,
        forward: async (note, m) => {
          // A custom secret is on the Worker env, not mirrored to process.env.
          const env = getAppContext().env as Record<string, unknown> | null;
          const ids = env?.ADMIN_USER_IDS;
          const owner =
            typeof ids === 'string' ? ids.split(',')[0]?.trim() : undefined;
          const to = owner ? await resolveUserEmail(owner) : null;
          if (!owner || !to) {
            console.error(
              `[newsletter] no owner address to forward mail from ${m.from} to`,
            );
            return;
          }
          await emailSend({
            userId: owner,
            to,
            transactional: true,
            subject: `[Ugly News inbox] ${m.fromName ?? m.from}: ${m.subject}`,
            html:
              `<p>${escapeHtml(note)}</p>` +
              `<p>From ${escapeHtml(m.from)} to ${escapeHtml(m.to)}.</p><hr>` +
              (m.html ?? `<pre>${escapeHtml(m.text ?? '')}</pre>`),
          });
        },
      },
      mail,
    );
  } catch (error) {
    result = {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
    await logInboxMail(wdb(), mail, result, now);
    throw error;
  }
  await logInboxMail(wdb(), mail, result, now);
});

export default app;
export { CollectionDO, SessionDO };
