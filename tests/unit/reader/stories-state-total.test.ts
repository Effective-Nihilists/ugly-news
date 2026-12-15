import { describe, expect, it } from 'vitest';
import {
  appendPage,
  emptyStories,
  progressOf,
  storiesTotal,
} from '../../../client/reader/storiesState';
import { card } from './cards';

const page = (ids: string[], unreadCount: number, more: boolean) => ({
  stories: ids.map((id) => card(id)),
  nextCursor: more ? { publishedAt: 1, id: ids.at(-1)! } : null,
  unreadCount,
});

// Feedback 2026-12-15: the bar measured pages loaded so far, so it jumped as
// more loaded; it should say how much of the whole list has been seen.
describe('storiesTotal', () => {
  it('an unread list counts the stories it started with, not just loaded', () => {
    let s = appendPage(emptyStories('unread|#0'), page(['a', 'b'], 90, true));
    expect(storiesTotal(s)).toBe(90);
    // Reading changes the live count, not the list's size.
    s = appendPage(s, page(['c', 'd'], 70, true));
    expect(storiesTotal(s)).toBe(90);
    expect(progressOf(45, storiesTotal(s))).toBe(0.5);
  });

  it('once every page is in, the list itself is the total', () => {
    const s = appendPage(
      emptyStories('unread|#0'),
      page(['a', 'b'], 90, false),
    );
    expect(storiesTotal(s)).toBe(2);
  });

  it('saved and read lists, with no count, use what has loaded', () => {
    const s = appendPage(emptyStories('saved|#0'), page(['a', 'b'], 90, true));
    expect(storiesTotal(s)).toBe(2);
  });

  it('progress stays between 0 and 1', () => {
    expect(progressOf(0, 0)).toBe(0);
    expect(progressOf(5, 3)).toBe(1);
  });
});
