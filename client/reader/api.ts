// The reader's calls to the server, typed from `readerRequests`. Each answer is
// checked against the endpoint's own output schema, so the screens get typed
// data without trusting the wire.
import { useMemo } from 'react';
import { createHttpClient, useAppOptional } from 'ugly-app/client';
import type {
  AppRegistryBase,
  RequestDef,
  RequestInput,
  RequestOutput,
} from 'ugly-app/shared';
import { readerRequests } from '../../shared/reader/requests';

type Reqs = typeof readerRequests;
type In<K extends keyof Reqs> = RequestInput<Reqs[K]>;
type Out<K extends keyof Reqs> = RequestOutput<Reqs[K]>;

/** The socket's `request`, or anything shaped like it (tests). */
export type RequestFn = (name: string, input: unknown) => Promise<unknown>;

export type StoriesInput = In<'readerStories'>;
export type StoriesPage = Out<'readerStories'>;
export type PrepareState = Out<'readerPrepare'>['states'][number];
export type PrefsInfo = Out<'readerPrefsGet'>;
export type SiteAddAnswer = Out<'readerSiteAdd'>;

export interface ReaderApi {
  stories(input: StoriesInput): Promise<StoriesPage>;
  story(storyId: string): Promise<Out<'readerStory'>>;
  mark(ops: In<'readerMark'>['ops']): Promise<void>;
  markAllRead(groupIds: string[]): Promise<number>;
  save(storyId: string, saved: boolean): Promise<boolean>;
  engage(events: In<'readerEngage'>['events']): Promise<void>;
  tasteReset(): Promise<void>;
  prepare(storyIds: string[]): Promise<PrepareState[]>;
  prefsGet(): Promise<Out<'readerPrefsGet'>>;
  prefsSet(ops: In<'readerPrefsSet'>['ops']): Promise<Out<'readerPrefsSet'>>;
  /** confirm false: only check the address and preview it; true: add it. */
  siteAdd(address: string, confirm: boolean): Promise<SiteAddAnswer>;
  /** The newsletter inbox's newest emails (owner only). */
  inbox?(): Promise<Out<'readerInbox'>['mails']>;
  /** One inbox email's body (owner only). */
  inboxMail?(id: string): Promise<string | null>;
  /** The newsletters made so far (optional: test fakes leave it out). */
  newsletters?(): Promise<Out<'readerNewsletters'>['newsletters']>;
}

function check<O>(name: string, def: RequestDef<unknown, O>, raw: unknown): O {
  const schema = def.outputSchema;
  if (!schema) throw new Error(`${name} has no output schema`);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    console.error(
      `[reader] ${name} answered an unexpected shape`,
      parsed.error,
    );
    throw new Error(`${name} answered an unexpected shape`);
  }
  return parsed.data;
}

export function createReaderApi(request: RequestFn): ReaderApi {
  const r = readerRequests;
  return {
    stories: async (input) =>
      check(
        'readerStories',
        r.readerStories,
        await request('readerStories', input).catch((error: unknown) => {
          // A resumed tab can lose its first reply. Repeat only this read,
          // preserving the exact cursor, batch and exclusions.
          if (error instanceof Error && error.message === 'Timeout: request')
            return request('readerStories', input);
          throw error;
        }),
      ),
    story: async (storyId) =>
      check(
        'readerStory',
        r.readerStory,
        await request('readerStory', { storyId }),
      ),
    mark: async (ops) => {
      check('readerMark', r.readerMark, await request('readerMark', { ops }));
    },
    markAllRead: async (groupIds) =>
      check(
        'readerMarkAllRead',
        r.readerMarkAllRead,
        await request('readerMarkAllRead', { groupIds }),
      ).marked,
    save: async (storyId, saved) =>
      check(
        'readerSave',
        r.readerSave,
        await request('readerSave', { storyId, saved }),
      ).saved,
    engage: async (events) => {
      check(
        'readerEngage',
        r.readerEngage,
        await request('readerEngage', { events }),
      );
    },
    tasteReset: async () => {
      check(
        'readerTasteReset',
        r.readerTasteReset,
        await request('readerTasteReset', {}),
      );
    },
    prepare: async (storyIds) =>
      check(
        'readerPrepare',
        r.readerPrepare,
        await request('readerPrepare', { storyIds }),
      ).states,
    prefsGet: async () =>
      check(
        'readerPrefsGet',
        r.readerPrefsGet,
        await request('readerPrefsGet', {}),
      ),
    prefsSet: async (ops) =>
      check(
        'readerPrefsSet',
        r.readerPrefsSet,
        await request('readerPrefsSet', { ops }),
      ),
    siteAdd: async (address, confirm) =>
      check(
        'readerSiteAdd',
        r.readerSiteAdd,
        await request('readerSiteAdd', { address, confirm }),
      ),
    inbox: async () =>
      check('readerInbox', r.readerInbox, await request('readerInbox', {}))
        .mails,
    inboxMail: async (id) =>
      check(
        'readerInboxMail',
        r.readerInboxMail,
        await request('readerInboxMail', { id }),
      ).html,
    newsletters: async () =>
      check(
        'readerNewsletters',
        r.readerNewsletters,
        await request('readerNewsletters', {}),
      ).newsletters,
  };
}

/**
 * The reader API over the app's socket, or over HTTP when signed out (there is
 * no app context then; the public endpoints still answer).
 */
export function useReaderApi(): ReaderApi {
  const socket = useAppOptional()?.socket ?? null;
  return useMemo(() => {
    if (socket)
      return createReaderApi((name, input) => socket.request(name, input));
    const http = createHttpClient<AppRegistryBase>({
      requests: readerRequests,
    });
    return createReaderApi((name, input) => http.request(name, input));
  }, [socket]);
}

/** The signed-in user's id, or null when signed out. Marks and saves need one. */
export function useUserId(): string | null {
  return useAppOptional()?.userId || null;
}
