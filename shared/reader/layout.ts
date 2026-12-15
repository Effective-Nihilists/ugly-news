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

/** A computer page: one to five stories, in list order. */
export interface Spread {
  template: 'one' | 'two' | 'three' | 'four' | 'five';
  cards: StoryCard[];
}

/** A comic taller than this (height / width) is shown alone, whole. */
const TALL_COMIC_RATIO = 0.8;
/**
 * Room on one page, in story slots. Five (feedback 2026-12-15: a page of two
 * or three stories left most of the screen empty).
 */
export const PAGE_ROOM = 5;
/** Room on a phone page: up to three stories, one column. */
export const PHONE_PAGE_ROOM = 3;
const TEMPLATES = ['one', 'two', 'three', 'four', 'five'] as const;

/**
 * Room a story takes on a page: a comic shows whole, so it takes two; any
 * other story takes one (only the page's lead picture is drawn large).
 */
function slots(c: StoryCard): number {
  return c.layout === 'comic' ? 2 : 1;
}

function isTallComic(c: StoryCard): boolean {
  if (c.layout !== 'comic') return false;
  const w = c.image?.w ?? 0;
  const h = c.image?.h ?? 0;
  // A comic of unknown size may be tall, and a comic always shows whole.
  if (w <= 0 || h <= 0) return true;
  return h / w > TALL_COMIC_RATIO;
}

/** Pages, and which one is still open (`null` when none is). */
interface Packed {
  spreads: Spread[];
  /** The page more stories would join: not full, and closed only by them. */
  open: number | null;
}

function pack(cards: StoryCard[], room: number): Packed {
  const pages: StoryCard[][] = [];
  let page: StoryCard[] = [];
  let used = 0;
  // Tall comics met while a page is filling: each gets the page right after it.
  let waiting: StoryCard[] = [];
  const close = () => {
    if (page.length > 0) pages.push(page);
    for (const c of waiting) pages.push([c]);
    page = [];
    used = 0;
    waiting = [];
  };
  for (const c of cards) {
    if (isTallComic(c)) {
      if (page.length === 0) pages.push([c]);
      else waiting.push(c);
      continue;
    }
    const size = slots(c);
    if (used + size > room) close();
    page.push(c);
    used += size;
    if (used >= room) close();
  }
  // Whatever is left is the open page, with the comics waiting behind it.
  const open = page.length > 0 ? pages.length : null;
  close();
  return {
    spreads: pages.map((p) => ({
      template: TEMPLATES[p.length - 1]!,
      cards: p,
    })),
    open,
  };
}

/**
 * Packs the list into computer pages. A wide comic takes two slots, any other
 * story one, and a page holds five slots (so at most five stories). A tall
 * comic (h/w > 0.8, or of unknown size) gets a page to itself: the page right
 * after the one filling when it comes up, so it never cuts a page short
 * (feedback 2026-12-15: short pages left the screen empty). Otherwise the
 * list's order is kept. The template is named for the number of stories.
 */
export function packSpreads(
  cards: StoryCard[],
  room: number = PAGE_ROOM,
): Spread[] {
  return pack(cards, room).spreads;
}

/**
 * The pages that can be shown while more stories may still arrive. The open
 * page (not yet full) is closed only by the end of the list, so the next batch
 * would join it: shown, it would reflow under the reader, and once passed its
 * new stories would never be seen or marked. So until the list is `done`, the
 * open page, and the tall comics waiting behind it, are held back. Pages before
 * it never change as stories are added, since packing is greedy from the start.
 */
export function settledSpreads(
  cards: StoryCard[],
  done: boolean,
  room: number = PAGE_ROOM,
): Spread[] {
  const { spreads, open } = pack(cards, room);
  if (done || open === null) return spreads;
  return spreads.slice(0, open);
}
