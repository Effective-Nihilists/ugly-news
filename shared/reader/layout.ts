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

/** A page: one to five stories, grouped by topic. */
export interface Spread {
  /** Named for the number of stories (a phone page of text holds four). */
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
/**
 * Room on a phone page: up to three stories, one column; four when they have
 * no pictures (PHONE_TEXT_SLOTS).
 */
export const PHONE_PAGE_ROOM = 3;
const TEMPLATES = ['one', 'two', 'three', 'four', 'five'] as const;

/**
 * Room a story takes on a page: a comic shows whole, so it takes two; any
 * other story takes one (only the page's lead picture is drawn large).
 */
function slots(c: StoryCard, textOnly: number): number {
  if (c.layout === 'comic') return 2;
  return isTextOnly(c) ? textOnly : 1;
}

/** A story with no picture to show: none in the feed, or it failed to load. */
export function isTextOnly(c: StoryCard): boolean {
  return c.image === null || c.imageState === 'failed';
}

/**
 * Room a story with no picture takes on a phone page: three quarters of a
 * slot, so a page of text-only stories holds four (feedback 2026-12-17:
 * three of them left the bottom third of the screen blank).
 */
export const PHONE_TEXT_SLOTS = 0.75;

export interface PackOptions {
  /** Room a text-only story takes (1 on a computer, PHONE_TEXT_SLOTS on a phone). */
  textOnlySlots?: number;
  /**
   * Pages the reader has already reached, as story ids, oldest first. They
   * keep their stories whatever changes later (a picture that fails would
   * otherwise repack the page under the reader); only stories that left the
   * list leave them. The rest of the list packs after them.
   */
  pinned?: readonly (readonly string[])[];
  /** How far ahead a page looks for its topic (TOPIC_LOOKAHEAD). */
  lookahead?: number;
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
 * How far ahead in the list a page looks for more stories of its topic: far
 * enough to fill most pages with one topic, near enough that the list stays
 * roughly newest first (owner, 2026-12-17: "make each page consistent,
 * showing all politics, or all auto, as possible").
 */
export const TOPIC_LOOKAHEAD = 30;

/** The topic a story is paged under: its group, else its own site. */
export function topicOf(c: StoryCard): string {
  return c.topic ?? c.siteId;
}

/** Pages, and how many of them more stories can no longer change. */
interface Packed {
  spreads: Spread[];
  settled: number;
}

/**
 * Builds pages from the front of the list. Each page takes the topic of the
 * first story left, fills with that topic's stories among the next
 * `lookahead`, and tops up with the next topics in list order, so no page is
 * cut short. A tall comic is never picked onto a page: one the page passed
 * gets the page right after it, and one at the front is a page alone.
 *
 * A page is settled when more stories cannot change it: it is full of its
 * own topic, or its whole window was loaded (or the list is done). Pages are
 * settled in order.
 */
function pack(
  cards: StoryCard[],
  room: number,
  done: boolean,
  textOnly: number,
  lookahead: number,
): Packed {
  const rest = cards.slice();
  const pages: StoryCard[][] = [];
  let settled = 0;
  let open = false;
  const push = (page: StoryCard[], fixed: boolean) => {
    pages.push(page);
    if (!open && fixed) settled = pages.length;
    else open = true;
  };
  while (rest.length > 0) {
    const first = rest[0]!;
    if (isTallComic(first)) {
      rest.shift();
      push([first], true);
      continue;
    }
    const complete = done || rest.length >= lookahead;
    const window = rest.slice(0, lookahead);
    const picked: number[] = [];
    const taken = new Set<number>();
    let used = 0;
    const take = (topic: string) => {
      for (let i = 0; i < window.length && used < room; i++) {
        const c = window[i]!;
        if (taken.has(i) || isTallComic(c) || topicOf(c) !== topic) continue;
        const size = slots(c, textOnly);
        if (used + size > room) continue;
        taken.add(i);
        picked.push(i);
        used += size;
      }
    };
    take(topicOf(first));
    // Full of its own topic, the page cannot change: more stories only come
    // later in the list. A top-up could still give way to its topic.
    const fullOfTopic = used >= room;
    for (let i = 0; i < window.length && used < room; i++) {
      const c = window[i]!;
      if (!taken.has(i) && !isTallComic(c)) take(topicOf(c));
    }
    const last = Math.max(...picked);
    // Tall comics the page passed, each on a page right after it.
    const waiting = window.filter((c, i) => i < last && isTallComic(c));
    const page = picked.map((i) => window[i]!);
    const gone = new Set([...page, ...waiting]);
    for (let i = rest.length - 1; i >= 0; i--)
      if (gone.has(rest[i]!)) rest.splice(i, 1);
    const fixed = complete || fullOfTopic;
    push(page, fixed);
    for (const c of waiting) push([c], fixed);
  }
  return { spreads: pages.map(toSpread), settled };
}

function toSpread(cards: StoryCard[]): Spread {
  return { template: TEMPLATES[Math.min(cards.length, 5) - 1]!, cards };
}

/** The pinned pages (see PackOptions) and the stories after them. */
function unpin(
  cards: StoryCard[],
  pinned: readonly (readonly string[])[],
): { head: Spread[]; rest: StoryCard[] } {
  if (pinned.length === 0) return { head: [], rest: cards };
  const byId = new Map(cards.map((c) => [c.id, c]));
  const used = new Set<string>();
  const head: Spread[] = [];
  for (const ids of pinned) {
    const page: StoryCard[] = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (c && !used.has(id)) page.push(c);
      used.add(id);
    }
    if (page.length > 0) head.push(toSpread(page));
  }
  // Tall comics the pinned pages passed keep their page right after them, as
  // `pack` gave them.
  let last = -1;
  cards.forEach((c, i) => {
    if (used.has(c.id)) last = i;
  });
  const passed = cards.filter(
    (c, i) => i < last && !used.has(c.id) && isTallComic(c),
  );
  for (const c of passed) head.push(toSpread([c]));
  const placed = new Set([...used, ...passed.map((c) => c.id)]);
  return { head, rest: cards.filter((c) => !placed.has(c.id)) };
}

/**
 * Packs the whole list into pages, by topic (see `pack`). A wide comic takes
 * two slots, any other story one (a text-only one `textOnlySlots`); a
 * computer page holds five slots, a phone page three. The template is named
 * for the number of stories.
 */
export function packSpreads(
  cards: StoryCard[],
  room: number = PAGE_ROOM,
  opts: PackOptions = {},
): Spread[] {
  return settledSpreads(cards, true, room, opts);
}

/**
 * The pages that can be shown while more stories may still arrive: the
 * pinned ones, then the settled ones. A page whose window reaches past the
 * loaded list could still gain stories of its topic, so it would reflow under
 * the reader, and once passed its new stories would never be seen or marked.
 */
export function settledSpreads(
  cards: StoryCard[],
  done: boolean,
  room: number = PAGE_ROOM,
  opts: PackOptions = {},
): Spread[] {
  const { head, rest } = unpin(cards, opts.pinned ?? []);
  const { spreads, settled } = pack(
    rest,
    room,
    done,
    opts.textOnlySlots ?? 1,
    opts.lookahead ?? TOPIC_LOOKAHEAD,
  );
  return [...head, ...spreads.slice(0, settled)];
}
