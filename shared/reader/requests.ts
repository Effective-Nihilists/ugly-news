import { authReq, req, z } from 'ugly-app/shared';
import {
  BatchSizeSchema,
  EngageEventSchema,
  InboxOutcomeSchema,
  MarkOpSchema,
} from './schemas';

export const PrefsDataSchema = z.object({
  groups: z.array(z.string()),
  siteOn: z.array(z.string()),
  siteOff: z.array(z.string()),
  mySites: z.array(z.string()),
  onboarded: z.boolean(),
  trackRead: z.boolean().optional(),
  groupStories: z.boolean().optional(),
  rankFeed: z.boolean().optional(),
  batchSize: BatchSizeSchema.optional(),
  showWhy: z.boolean().optional(),
});

export const PrefsOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.enum(['subscribe', 'unsubscribe']),
    groupId: z.string().min(1).max(200),
  }),
  z.object({
    op: z.enum(['siteOn', 'siteOff']),
    siteId: z.string().min(1).max(200),
  }),
  z.object({
    op: z.literal('removeMySite'),
    siteId: z.string().min(1).max(200),
  }),
  z.object({ op: z.literal('onboarded') }),
  z.object({ op: z.literal('trackRead'), on: z.boolean() }),
  z.object({ op: z.literal('groupStories'), on: z.boolean() }),
  z.object({ op: z.literal('rankFeed'), on: z.boolean() }),
  z.object({ op: z.literal('showWhy'), on: z.boolean() }),
  z.object({ op: z.literal('batchSize'), size: BatchSizeSchema }),
]);

export const UserSiteSchema = z.object({
  id: z.string(),
  feedUrl: z.string(),
  siteUrl: z.string(),
  name: z.string(),
});

const PreviewItemSchema = z.object({
  title: z.string(),
  url: z.string().nullable(),
  publishedAt: z.number().nullable(),
});

const StoryOtherSchema = z.object({
  id: z.string(),
  siteId: z.string(),
  siteName: z.string(),
  title: z.string(),
  url: z.string(),
  publishedAt: z.number(),
  snippet: z.string(),
  read: z.boolean(),
});

const StoryCardSchema = z.object({
  id: z.string(),
  siteId: z.string(),
  siteName: z.string(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  publishedAt: z.number(),
  snippet: z.string(),
  image: z
    .object({
      src: z.string(),
      w: z.number().nullable(),
      h: z.number().nullable(),
    })
    .nullable(),
  imageState: z.enum(['none', 'pending', 'ready', 'failed']),
  layout: z.enum(['comic', 'visual', 'news']),
  read: z.boolean(),
  saved: z.boolean(),
  others: z.array(StoryOtherSchema),
  topic: z.string().optional(),
  why: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('sites'), n: z.number() }),
      z.object({ kind: z.literal('interest'), title: z.string() }),
      z.object({ kind: z.literal('explore') }),
      z.object({ kind: z.literal('older') }),
    ])
    .optional(),
});

const StoryFullSchema = StoryCardSchema.extend({
  html: z.string(),
  previewOnly: z.boolean(),
  leadSrc: z.string().nullable().optional(),
});

const StoryCursorSchema = z.object({
  publishedAt: z.number(),
  id: z.string().min(1).max(400),
});

const PrepareStateSchema = z.object({
  id: z.string(),
  imageState: StoryCardSchema.shape.imageState,
  image: StoryCardSchema.shape.image,
});

export const readerRequests = {
  /** The newsletter inbox's newest emails (owner only). */
  readerInbox: authReq({
    input: z.object({}),
    output: z.object({
      mails: z.array(
        z.object({
          _id: z.string(),
          receivedAt: z.number(),
          to: z.string(),
          from: z.string(),
          fromName: z.string().nullable(),
          subject: z.string(),
          outcome: InboxOutcomeSchema,
          detail: z.string(),
          siteId: z.string().nullable(),
          siteName: z.string().nullable(),
          titles: z.array(z.string()),
        }),
      ),
    }),
  }),

  /** One inbox email's body (owner only). */
  readerInboxMail: authReq({
    input: z.object({ id: z.string().min(1).max(100) }),
    output: z.object({ html: z.string().nullable() }),
  }),

  /** The newsletters made so far (they are not in catalog.json). */
  readerNewsletters: req({
    input: z.object({}),
    output: z.object({
      newsletters: z.array(
        z.object({ id: z.string(), name: z.string(), siteUrl: z.string() }),
      ),
    }),
  }),

  readerPrefsGet: authReq({
    input: z.object({}),
    output: z.object({
      prefs: PrefsDataSchema,
      userSites: z.array(UserSiteSchema),
      failing: z.array(
        z.object({
          siteId: z.string(),
          since: z.number(),
          /** The newest post seen, for the note in settings. */
          lastPostAt: z.number().nullable(),
        }),
      ),
    }),
  }),

  readerPrefsSet: authReq({
    input: z.object({ ops: z.array(PrefsOpSchema).min(1).max(200) }),
    output: z.object({ prefs: PrefsDataSchema }),
    rateLimit: { max: 60, window: 60 },
  }),

  readerSiteAdd: authReq({
    input: z.object({
      address: z.string().min(1).max(2000),
      /** Omitted or false: only check, showing the preview. True: add it. */
      confirm: z.boolean().optional(),
    }),
    output: z.union([
      z.object({
        site: UserSiteSchema.extend({ builtIn: z.boolean() }),
        preview: z.array(PreviewItemSchema),
        note: z.string().optional(),
      }),
      z.object({ error: z.enum(['no-feed', 'unreachable', 'limit']) }),
    ]),
    rateLimit: { max: 10, window: 60 },
  }),

  readerMark: authReq({
    input: z.object({ ops: z.array(MarkOpSchema).min(1).max(500) }),
    output: z.object({ ok: z.literal(true) }),
    rateLimit: { max: 60, window: 60 },
  }),

  /** What the reader did with stories, for the ranked feed's taste. */
  readerEngage: authReq({
    input: z.object({ events: z.array(EngageEventSchema).min(1).max(200) }),
    output: z.object({ ok: z.literal(true) }),
    rateLimit: { max: 60, window: 60 },
  }),

  /** Settings' "Reset what the feed has learned". */
  readerTasteReset: authReq({
    input: z.object({}),
    output: z.object({ ok: z.literal(true) }),
    rateLimit: { max: 10, window: 60 },
  }),

  /** The menu's "Mark all read": every story the Unread list has now. */
  readerMarkAllRead: authReq({
    input: z.object({
      groupIds: z.array(z.string().min(1).max(200)).max(200),
    }),
    output: z.object({ marked: z.number() }),
    rateLimit: { max: 10, window: 60 },
  }),

  readerSave: authReq({
    input: z.object({
      storyId: z.string().min(1).max(200),
      saved: z.boolean(),
    }),
    output: z.object({ saved: z.boolean() }),
    rateLimit: { max: 60, window: 60 },
  }),

  /** The list. Public so signed-out visitors can browse chosen groups. */
  readerStories: req({
    input: z.object({
      filter: z.enum(['unread', 'read', 'saved']),
      groupIds: z.array(z.string().min(1).max(200)).max(200),
      cursor: StoryCursorSchema.optional(),
      limit: z.number().int().min(1).max(60).optional(),
      exclude: z.array(z.string().min(1).max(200)).max(3000).optional(),
      batch: z.number().int().min(1).max(1000).optional(),
    }),
    output: z.object({
      stories: z.array(StoryCardSchema),
      nextCursor: StoryCursorSchema.nullable(),
      unreadCount: z.number(),
      ranked: z.boolean(),
      more: z.boolean(),
    }),
    rateLimit: { max: 120, window: 60 },
  }),

  /** One story for the reader view: the feed's own text. */
  readerStory: req({
    input: z.object({ storyId: z.string().min(1).max(400) }),
    output: StoryFullSchema.nullable(),
    rateLimit: { max: 120, window: 60 },
  }),

  /** Prepare the next stories ahead of the reader: picture to WebP once. */
  readerPrepare: req({
    input: z.object({
      storyIds: z.array(z.string().min(1).max(400)).max(12),
    }),
    output: z.object({ states: z.array(PrepareStateSchema) }),
    rateLimit: { max: 60, window: 60 },
  }),
};
