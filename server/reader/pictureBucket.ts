// Where the reader's story pictures live: the framework's public bucket, under
// one prefix. Shared by the picture writer and the daily clean-up so both name
// the same place; the clean-up only deletes keys under the prefix.
import type { StorageBucket } from 'ugly-app/server';

export const READER_PICTURE_BUCKET: StorageBucket = 'public';
export const READER_PICTURE_PREFIX = 'reader/img/';

/** UTC calendar day (YYYY-MM-DD) of a timestamp: the picture's day folder. */
export function pictureDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * R2 key of a story's prepared picture, filed by the story's publish day so
 * the daily clean-up can remove whole day folders.
 */
export function pictureKey(storyId: string, publishedAt: number): string {
  return `${READER_PICTURE_PREFIX}${pictureDay(publishedAt)}/${storyId}.webp`;
}
