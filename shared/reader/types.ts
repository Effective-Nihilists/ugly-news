import type { InferDocType } from 'ugly-app/shared';
import type {
  ReaderFeedSchema,
  ReaderPrefsSchema,
  ReaderStorySchema,
  ReaderUserSiteSchema,
} from './schemas';

export type ReaderStory = InferDocType<typeof ReaderStorySchema>;
export type ReaderFeed = InferDocType<typeof ReaderFeedSchema>;
export type ReaderUserSite = InferDocType<typeof ReaderUserSiteSchema>;
export type ReaderPrefs = InferDocType<typeof ReaderPrefsSchema>;
