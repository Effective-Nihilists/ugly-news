import type { InferDocType } from 'ugly-app/shared';
import type {
  ReaderFeedSchema,
  ReaderMarkBatchSchema,
  ReaderPrefsSchema,
  ReaderSavedSchema,
  ReaderStorySchema,
  ReaderUserSiteSchema,
} from './schemas';

export type ReaderStory = InferDocType<typeof ReaderStorySchema>;
export type ReaderFeed = InferDocType<typeof ReaderFeedSchema>;
export type ReaderUserSite = InferDocType<typeof ReaderUserSiteSchema>;
export type ReaderPrefs = InferDocType<typeof ReaderPrefsSchema>;
export type ReaderMarkBatch = InferDocType<typeof ReaderMarkBatchSchema>;
export type ReaderSaved = InferDocType<typeof ReaderSavedSchema>;
