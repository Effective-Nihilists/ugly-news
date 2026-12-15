// How a story is laid out in the list and the reader. Pure, shared with the
// client.

import type { StoryCard } from './types';

export type StoryLayout = 'comic' | 'visual' | 'news';

/** Under this many words, a story with a picture is mostly the picture. */
const VISUAL_MAX_WORDS = 80;

/**
 * A comic site's post with a picture is a comic; any other picture with under
 * 80 words of text is visual; everything else reads as news.
 */
export function storyLayout(s: {
  comic: boolean;
  hasImage: boolean;
  words: number;
}): StoryLayout {
  if (!s.hasImage) return 'news';
  if (s.comic) return 'comic';
  return s.words < VISUAL_MAX_WORDS ? 'visual' : 'news';
}

/** A computer page: one to four stories, in list order. */
export interface Spread {
  template: 'one' | 'two' | 'three' | 'four';
  cards: StoryCard[];
}

/** A comic taller than this (height / width) is shown alone, whole. */
const TALL_COMIC_RATIO = 0.8;
/** Room on one page, counted in news-story slots. */
const PAGE_ROOM = 4;
const TEMPLATES = ['one', 'two', 'three', 'four'] as const;

/** Room a story takes on a page, in news-story slots. */
function slots(c: StoryCard): number {
  return c.layout === 'news' ? 1 : 2;
}

function isTallComic(c: StoryCard): boolean {
  if (c.layout !== 'comic') return false;
  const w = c.image?.w ?? 0;
  const h = c.image?.h ?? 0;
  // A comic of unknown size may be tall, and a comic always shows whole.
  if (w <= 0 || h <= 0) return true;
  return h / w > TALL_COMIC_RATIO;
}

/**
 * Packs the list into computer pages, keeping its order. A news story takes one
 * slot, a visual story or a wide comic takes two, and a page holds four slots
 * (so at most four stories). A tall comic (h/w > 0.8, or of unknown size) gets a
 * page to itself. A story that does not fit starts the next page; the template
 * is named for the number of stories on the page.
 */
export function packSpreads(cards: StoryCard[]): Spread[] {
  const pages: StoryCard[][] = [];
  let page: StoryCard[] = [];
  let used = 0;
  const close = () => {
    if (page.length > 0) pages.push(page);
    page = [];
    used = 0;
  };
  for (const c of cards) {
    if (isTallComic(c)) {
      close();
      pages.push([c]);
      continue;
    }
    const size = slots(c);
    if (used + size > PAGE_ROOM) close();
    page.push(c);
    used += size;
  }
  close();
  return pages.map((p) => ({ template: TEMPLATES[p.length - 1]!, cards: p }));
}

/**
 * The pages that can be shown while more stories may still arrive. The last
 * page `packSpreads` makes is closed only by the end of the list, so the next
 * batch would join it: shown, it would reflow under the reader, and once
 * passed its new stories would never be seen or marked. So until the list is
 * `done`, that last page is held back unless it is already closed for good:
 * full (four slots) or a tall comic alone. Pages before it never change as
 * stories are added, since packing is greedy from the start.
 */
export function settledSpreads(cards: StoryCard[], done: boolean): Spread[] {
  const spreads = packSpreads(cards);
  const last = spreads[spreads.length - 1];
  if (done || !last) return spreads;
  const only = last.cards.length === 1 ? last.cards[0] : undefined;
  const closed =
    (only !== undefined && isTallComic(only)) ||
    last.cards.reduce((n, c) => n + slots(c), 0) >= PAGE_ROOM;
  return closed ? spreads : spreads.slice(0, -1);
}
