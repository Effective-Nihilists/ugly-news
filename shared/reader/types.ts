import type { InferDocType } from 'ugly-app/shared';
import type {
  ReaderFeedSchema,
  ReaderStorySchema,
  ReaderUserSiteSchema,
} from './schemas';

export type ReaderStory = InferDocType<typeof ReaderStorySchema>;
export type ReaderFeed = InferDocType<typeof ReaderFeedSchema>;
export type ReaderUserSite = InferDocType<typeof ReaderUserSiteSchema>;
