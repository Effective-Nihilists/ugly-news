import type { InferDocType } from 'ugly-app/shared';
import type { StoryLayout } from './layout';
import type {
  ReaderFeedSchema,
  ReaderImagesDaySchema,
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
export type ReaderImagesDay = InferDocType<typeof ReaderImagesDaySchema>;

/** The picture states a card shows; the importer's `todo` reads as `pending`. */
export type StoryCardImageState = 'none' | 'pending' | 'ready' | 'failed';

/** One story in a list. */
export interface StoryCard {
  id: string;
  siteId: string;
  siteName: string;
  title: string;
  url: string;
  author: string | null;
  publishedAt: number;
  snippet: string;
  image: { src: string; w: number | null; h: number | null } | null;
  imageState: StoryCardImageState;
  layout: StoryLayout;
  read: boolean;
  saved: boolean;
}

/** One story opened in the reader. */
export interface StoryFull extends StoryCard {
  /** The feed's own HTML, sanitised. */
  html: string;
  /** The feed shares only a summary of the post. */
  previewOnly: boolean;
}
