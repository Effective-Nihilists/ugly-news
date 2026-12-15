import { authReq, z } from 'ugly-app/shared';
import { MarkOpSchema } from './schemas';

export const PrefsDataSchema = z.object({
  groups: z.array(z.string()),
  siteOn: z.array(z.string()),
  siteOff: z.array(z.string()),
  mySites: z.array(z.string()),
  onboarded: z.boolean(),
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

export const readerRequests = {
  readerPrefsGet: authReq({
    input: z.object({}),
    output: z.object({
      prefs: PrefsDataSchema,
      userSites: z.array(UserSiteSchema),
      failing: z.array(z.object({ siteId: z.string(), since: z.number() })),
    }),
  }),

  readerPrefsSet: authReq({
    input: z.object({ ops: z.array(PrefsOpSchema).min(1).max(200) }),
    output: z.object({ prefs: PrefsDataSchema }),
    rateLimit: { max: 60, window: 60 },
  }),

  readerSiteAdd: authReq({
    input: z.object({ address: z.string().min(1).max(2000) }),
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

  readerSave: authReq({
    input: z.object({
      storyId: z.string().min(1).max(200),
      saved: z.boolean(),
    }),
    output: z.object({ saved: z.boolean() }),
    rateLimit: { max: 60, window: 60 },
  }),
};
