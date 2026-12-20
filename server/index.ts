import {
  createApp,
  flushPerf,
  recordFeedback,
  recordPerf,
  sendEmailToUser,
  uglyBotRequest,
  type AppConfigurator,
  type InboundEmail,
  type RequestHandlers,
} from 'ugly-app';
import { enableConversations } from 'ugly-app/conversation/server';
import { enableCollab } from 'ugly-app/collab/server';
import { dbDefaults } from 'ugly-app/shared';
import { messages, requests } from '../shared/api';
import type { Todo } from '../shared/collections';
import { collections } from '../shared/collections';
import { readerDb, readerPush, setReaderDb, setReaderPush } from './reader/db';
import { readerMark, readerSave } from './reader/marks';
import { readerEngage, readerTasteReset } from './reader/engage';
import { readerPrefsGet, readerPrefsSet, readerSiteAdd } from './reader/prefs';
import { prepareDeps, readerPrepare } from './reader/prepare';
import { fetcherFromEnv } from './reader/safeFetch';
import { ensureNewsletters, listNewsletters } from './reader/newsletter';
import { isOwner, readerInbox, readerInboxMail } from './reader/inbox';
import { catalog } from '../shared/reader/catalog';
import {
  adapterDeps,
  readerMarkAllRead,
  readerStories,
  readerStory,
} from './reader/stories';
import { wasmCodec } from './reader/codec-wasm';
import { createReaderWorkers } from './reader/workers';
import { cronTasks } from '../shared/cron';
import { experiments } from '../shared/experiments';
import en from '../shared/lang/en';
import es from '../shared/lang/es';
import { pages } from '../shared/pages';
import { stringsDef } from '../shared/strings';

// Plain safeFetch, unless an e2e run allows its loopback fixture server.
const siteAddFetcher = fetcherFromEnv(process.env);

/** Runs after the newsletters are in the catalog (they come from the db). */
async function withNewsletters<T>(run: () => Promise<T>): Promise<T> {
  await ensureNewsletters(readerDb());
  return run();
}

const app = createApp(
  { requests, messages },
  {
    readerInbox: (userId) =>
      withNewsletters(() =>
        readerInbox(
          readerDb(),
          isOwner(userId, process.env.ADMIN_USER_IDS),
          (id) => catalog.siteById.get(id)?.name ?? null,
        ),
      ),
    readerInboxMail: (userId, { id }) =>
      readerInboxMail(
        readerDb(),
        isOwner(userId, process.env.ADMIN_USER_IDS),
        id,
      ),
    readerNewsletters: () =>
      withNewsletters(() =>
        Promise.resolve({ newsletters: listNewsletters() }),
      ),
    readerPrefsGet: (userId) =>
      withNewsletters(() => readerPrefsGet(readerDb(), userId, Date.now())),
    readerPrefsSet: (userId, { ops }) =>
      withNewsletters(() => readerPrefsSet(readerDb(), userId, ops)),
    readerMark: (userId, { ops }) =>
      readerMark(readerDb(), userId, ops, Date.now()),
    readerEngage: (userId, { events }) => {
      const deps = adapterDeps(readerDb());
      return readerEngage(deps.db, deps.sql, userId, events, deps.now);
    },
    readerTasteReset: (userId) => readerTasteReset(readerDb(), userId),
    readerSave: (userId, { storyId, saved }) =>
      readerSave(readerDb(), userId, storyId, saved, Date.now()),
    readerSiteAdd: (userId, { address, confirm }) =>
      readerSiteAdd(readerDb(), userId, address, {
        confirm: confirm ?? false,
        fetcher: siteAddFetcher,
      }),
    readerStories: (userId, input) =>
      withNewsletters(() =>
        readerStories(adapterDeps(readerDb()), userId, input),
      ),
    readerMarkAllRead: (userId, input) =>
      withNewsletters(() =>
        readerMarkAllRead(adapterDeps(readerDb()), userId, input),
      ),
    readerStory: (userId, { storyId }) =>
      withNewsletters(() =>
        readerStory(adapterDeps(readerDb()), userId, storyId),
      ),
    readerPrepare: (_userId, { storyIds }) =>
      readerPrepare(prepareDeps(readerDb()), storyIds),

    createTodo: async (userId, { text }) => {
      const _id = crypto.randomUUID();
      const todo: Todo = { _id, userId, text, done: false, ...dbDefaults() };
      await app.db.setDoc(collections.todo, todo);
      return { id: _id };
    },

    toggleTodo: async (userId, { todoId }) => {
      const todo = await app.db.getDoc(collections.todo, todoId);
      if (!todo?.userId || todo.userId !== userId)
        throw new Error('Todo not found');
      const updated: Todo = { ...todo, done: !todo.done, ...dbDefaults() };
      await app.db.setDoc(collections.todo, updated);
      return { done: updated.done };
    },

    deleteTodo: async (userId, { todoId }) => {
      const todo = await app.db.getDoc(collections.todo, todoId);
      if (!todo?.userId || todo.userId !== userId)
        throw new Error('Todo not found');
      await app.db.deleteDoc(collections.todo, todoId);
      return { ok: true };
    },

    sendPush: async (
      _userId,
      { targetUserId, title, body, page, query, imageUrl },
    ): Promise<{ sent: boolean }> => {
      try {
        // Route-checked send via the injected push (see setReaderPush below); the
        // framework resolves `page` against the route table and builds the
        // absolute URL. A raw/absolute path can no longer be sent.
        const result = await readerPush()({
          targetUserId,
          title,
          body,
          page,
          ...(query ? { query } : {}),
          ...(imageUrl ? { imageUrl } : {}),
        });
        return { sent: result.sent };
      } catch (e) {
        console.error(e);
        return { sent: false };
      }
    },

    triggerTestError: (_userId, { message }) => {
      const msg = message ?? 'Test server error triggered intentionally';
      throw new Error(msg);
    },

    testWorkerThrow: (_userId, { message }) => {
      const msg = message ?? 'Worker task exception test';
      throw new Error(msg);
    },

    testWorkerDbMutation: async (
      userId,
      { text },
    ): Promise<{ id: string; verified: boolean }> => {
      const _id = `worker-test-${crypto.randomUUID()}`;
      const todo: Todo = { _id, userId, text, done: false, ...dbDefaults() };
      await app.db.setDoc(collections.todo, todo);
      const readBack = await app.db.getDoc(collections.todo, _id);
      const verified = readBack?._id === _id && readBack?.text === text;
      await app.db.deleteDoc(collections.todo, _id);
      return { id: _id, verified };
    },

    // eslint-disable-next-line @typescript-eslint/require-await
    testWorkerConsoleError: async (_userId, { message }) => {
      const msg = message ?? `[WorkerTest] console.error test ${Date.now()}`;
      console.error(msg);
      return { logged: true };
    },

    triggerTestPerf: async (userId, { operation, durationMs }) => {
      recordPerf(operation, durationMs, userId);
      await flushPerf();
      return { ok: true };
    },

    triggerTestFeedback: async (userId, { type, description }) => {
      await recordFeedback({ type, description, userId });
      return { ok: true };
    },

    sendTestEmail: async (callerId, { userId, subject, html, id }) => {
      // A test mail goes only to the caller: any signed-in user naming any
      // user id would make this a way to mail strangers from ugly.bot.
      if (userId !== callerId) return { ok: false };
      // ugly.bot resolves the recipient, renders the mail from plain text and
      // sends; the app never sees the address. `ok` means ugly.bot accepted
      // the mail, not that it arrived.
      const text = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n\n')
        .replace(/<[^>]*>/g, '')
        .trim();
      const result = await sendEmailToUser(userId, {
        subject,
        text: text || subject,
        transactional: true,
        ...(id ? { category: id } : {}),
      });
      return { ok: result.accepted };
    },
  } satisfies RequestHandlers<typeof requests>,
  collections,
  (configurator: AppConfigurator) => {
    configurator.setPages({ pages });
    configurator.setExperiments(experiments);
    const tables: Record<string, Record<string, string>> = {
      en: en as unknown as Record<string, string>,
      es: es as unknown as Record<string, string>,
    };
    configurator.setStrings({
      defaultLang: stringsDef.defaultLang,
      langs: stringsDef.langs,
      criticalKeys: stringsDef.criticalKeys,
      getTable: (lang) => tables[lang] ?? tables[stringsDef.defaultLang]!,
    });
    configurator.setWorkers(
      cronTasks,
      createReaderWorkers(readerDb, { codec: wasmCodec }),
    );
    configurator.setOnEmail(async (inbound: InboundEmail) => {
      await Promise.resolve();
      console.log('[Email] Received:', {
        from: inbound.from,
        id: inbound.id,
        subject: inbound.subject,
      });
    });

    // ── Conversations (AI chat) ────────────────────────────────────────────
    // Note: ConversationDeps.db is set lazily since `app` isn't assigned yet during createApp.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const convDeps: any = {
      db: null,
      collections: {},
      userGet: () => null,
      userPrivateGet: () => null,
    };

    const convServer = enableConversations(
      configurator,
      {
        conversationCollection: 'conversation',
        messageCollection: 'message',
        aiChat: {
          async *onMessage(session, userMessage) {
            const data = await uglyBotRequest('textGen', {
              model: 'gemini_2_5_flash',
              messages: [
                ...session.messages.map((m) => ({
                  role: m.role,
                  content: m.text,
                })),
                { role: 'user' as const, content: userMessage },
              ],
              options: { maxTokens: 512 },
            });
            const content = data?.message.content;
            yield typeof content === 'string' ? content : '';
          },
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      convDeps,
    );

    // ── Collaborative editing ──────────────────────────────────────────────
    enableCollab(configurator, {
      async loadState(docId) {
        try {
          const doc = await app.db.getDoc(collections.collabDoc, docId);
          return doc?.yjsState ?? null;
        } catch {
          return null;
        }
      },
      async saveState(docId, state, serialized) {
        await app.db.setDoc(collections.collabDoc, {
          _id: docId,
          yjsState: state.yjsState,
          serialized,
          lastSyncedAt: state.lastSyncedAt,
          ...dbDefaults(),
        });
      },
    });

    // Set db after app is initialized (app isn't available during createApp)
    configurator.setOnAfterStart((db) => {
      convDeps.db = db;
      convServer.setDb(db);
      setReaderDb(db);
      return Promise.resolve();
    });
  },
);

// Route-checked push binding — placed after `app` is fully defined so its type
// is resolved (referencing `app.pushSend` inside createApp would be circular).
// The sendPush handler sends through readerPush().
setReaderPush((input) =>
  app.pushSend(input as Parameters<typeof app.pushSend>[0]),
);

// eslint-disable-next-line @typescript-eslint/dot-notation
const port = parseInt(process.env['PORT'] ?? '4321');
await app.start(port);
