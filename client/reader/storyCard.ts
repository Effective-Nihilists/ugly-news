// Small facts about a story card, shared by the pages and the reader view:
// whether its picture shows, and how old it is.
import type { StoryCard, Why } from '../../shared/reader/types';

export type PictureMode = 'pending' | 'picture' | 'none';

export function pictureMode(card: StoryCard, broken: boolean): PictureMode {
  if (card.imageState === 'pending') return 'pending';
  if (card.image && card.imageState !== 'failed' && !broken) return 'picture';
  return 'none';
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function ageText(publishedAt: number, now: number): string {
  const min = Math.floor(Math.max(0, now - publishedAt) / 60_000);
  const unit = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? '' : 's'} ago`;
  if (min < 1) return 'just now';
  if (min < 60) return unit(min, 'minute');
  const hours = Math.floor(min / 60);
  if (hours < 24) return unit(hours, 'hour');
  return unit(Math.floor(hours / 24), 'day');
}

/** Why a ranked list shows a story, in plain words (real titles only). */
export function whyText(why: Why): string {
  switch (why.kind) {
    case 'sites':
      return `${why.n} of your sites`;
    case 'interest':
      return `Because you read "${why.title}"`;
    case 'explore':
      return 'Outside your usual';
    case 'older':
      return 'Older';
  }
}

/**
 * The batch an engagement event reports for a card: its ranked batch, or
 * none for an "Older" top-up story or a plain list, so the day counters keep
 * ranked and older stories apart.
 */
export function engageBatch(card: StoryCard): number | undefined {
  return card.why?.kind === 'older' ? undefined : card.batch;
}
