import type { InferDocType } from 'ugly-app/shared';
import type { StoryLayout } from './layout';
import type {
  ReaderFeedSchema,
  ReaderImagesDaySchema,
  ReaderMarkBatchSchema,
  ReaderPrefsSchema,
  ReaderClusterSchema,
  ReaderSavedSchema,
  ReaderStorySchema,
  ReaderStoryVecSchema,
  ReaderUserSiteSchema,
  ReaderInboxMailSchema,
  ReaderNewsletterSchema,
} from './schemas';

export type ReaderStory = InferDocType<typeof ReaderStorySchema>;
export type ReaderFeed = InferDocType<typeof ReaderFeedSchema>;
export type ReaderUserSite = InferDocType<typeof ReaderUserSiteSchema>;
export type ReaderNewsletter = InferDocType<typeof ReaderNewsletterSchema>;
export type ReaderInboxMail = InferDocType<typeof ReaderInboxMailSchema>;
export type ReaderPrefs = InferDocType<typeof ReaderPrefsSchema>;
export type ReaderMarkBatch = InferDocType<typeof ReaderMarkBatchSchema>;
export type ReaderSaved = InferDocType<typeof ReaderSavedSchema>;
export type ReaderImagesDay = InferDocType<typeof ReaderImagesDaySchema>;
export type ReaderStoryVec = InferDocType<typeof ReaderStoryVecSchema>;
export type ReaderCluster = InferDocType<typeof ReaderClusterSchema>;

/** The picture states a card shows; the importer's `todo` reads as `pending`. */
export type StoryCardImageState = 'none' | 'pending' | 'ready' | 'failed';

/** Another site's version of a card's story (same group, a site the reader follows). */
export interface StoryOther {
  id: string;
  siteId: string;
  siteName: string;
  title: string;
  url: string;
  publishedAt: number;
  snippet: string;
  read: boolean;
}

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
  /** Other sites' versions, oldest first; empty when the story stands alone. */
  others: StoryOther[];
  /**
   * The group the list pages this story under (`packSpreads`): the first
   * group of its site, in catalog order, among those the list covers.
   * Missing means its site is its topic.
   */
  topic?: string | undefined;
  /** Why a ranked list shows this story (server/reader/taste.ts). */
  why?: Why | undefined;
  /** Client only: the ranked batch this card came in, 1 first. */
  batch?: number | undefined;
}

/**
 * Why a ranked list shows a story: covered by several of the reader's sites,
 * close to a story they read (its real title), a deliberate pick outside
 * their usual, or an older story past the ranked window.
 */
export type Why =
  | { kind: 'sites'; n: number }
  | { kind: 'interest'; title: string }
  | { kind: 'explore' }
  | { kind: 'older' };

/** One story opened in the reader. */
export interface StoryFull extends StoryCard {
  /** The feed's own HTML, sanitised. */
  html: string;
  /** The feed shares only a summary of the post. */
  previewOnly: boolean;
  /**
   * The publisher's address of the lead picture (the card's may be our stored
   * copy), so the reader can drop it from the text it heads.
   */
  leadSrc?: string | null | undefined;
}
