import { describe, expect, it } from 'vitest';
import {
  appendPage,
  dropSites,
  emptyStories,
  mergePrepared,
  nextToPrepare,
  setRead,
  setSaved,
  stillPending,
  STORIES_PAGE_SIZE,
} from '../../../client/reader/storiesState';
import { UNREAD_COUNT_CAP } from '../../../shared/reader/marks';
import { card } from './cards';

const page = (ids: string[], unreadCount = 10) => ({
  stories: ids.map((id) => card(id)),
  nextCursor: ids.length ? { publishedAt: 1, id: ids[ids.length - 1]! } : null,
  unreadCount,
});

describe('stories state', () => {
  it('loads pages of 40', () => expect(STORIES_PAGE_SIZE).toBe(40));

  it('appends pages in order and skips stories already in the list', () => {
    let s = appendPage(emptyStories('k'), page(['a', 'b']));
    s = appendPage(s, page(['b', 'c']));
    expect(s.list.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(s.cursor).toEqual({ publishedAt: 1, id: 'c' });
    expect(s.done).toBe(false);
    s = appendPage(s, page([]));
    expect(s.done).toBe(true);
  });

  it('marking read keeps the story in the list and counts it down', () => {
    let s = appendPage(emptyStories('k'), page(['a', 'b'], 7));
    s = setRead(s, ['a', 'a', 'zzz'], true);
    expect(s.list.map((c) => [c.id, c.read])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(s.unreadCount).toBe(6);
    s = setRead(s, ['a'], true);
    expect(s.unreadCount).toBe(6);
    s = setRead(s, ['a'], false);
    expect(s.unreadCount).toBe(7);
    expect(s.list).toHaveLength(2);
  });

  it('a capped count stays capped', () => {
    let s = appendPage(emptyStories('k'), page(['a'], UNREAD_COUNT_CAP));
    s = setRead(s, ['a'], true);
    expect(s.unreadCount).toBe(UNREAD_COUNT_CAP);
  });

  it('saving flips one story', () => {
    const s = setSaved(
      appendPage(emptyStories('k'), page(['a', 'b'])),
      'b',
      true,
    );
    expect(s.list.map((c) => c.saved)).toEqual([false, true]);
  });

  it('merges prepared picture states into the list', () => {
    const s = mergePrepared(appendPage(emptyStories('k'), page(['a', 'b'])), [
      {
        id: 'b',
        imageState: 'ready',
        image: { src: 'https://img/b.webp', w: 10, h: 5 },
      },
    ]);
    expect(s.list[1]!.imageState).toBe('ready');
    expect(s.list[1]!.image?.src).toBe('https://img/b.webp');
    expect(s.list[0]!.imageState).toBe('none');
  });
});

describe('prepare ahead', () => {
  const list = Array.from({ length: 30 }, (_, i) => card(`s${i}`));

  it('asks for the next 10 not yet requested', () => {
    expect(nextToPrepare(list, 0, new Set())).toEqual(
      list.slice(0, 10).map((c) => c.id),
    );
    expect(nextToPrepare(list, -1, new Set(['s0', 's2']))).toEqual([
      's1',
      's3',
      's4',
      's5',
      's6',
      's7',
      's8',
      's9',
      's10',
      's11',
    ]);
    expect(nextToPrepare(list, 25, new Set())).toEqual([
      's25',
      's26',
      's27',
      's28',
      's29',
    ]);
  });

  it('re-polls only stories whose picture is still being made', () => {
    expect(
      stillPending([
        { id: 'a', imageState: 'pending', image: null },
        { id: 'b', imageState: 'ready', image: null },
        { id: 'c', imageState: 'none', image: null },
        { id: 'd', imageState: 'failed', image: null },
      ]),
    ).toEqual(['a']);
  });

  // Feedback 2026-12-16: unfollowing a site left its stories in the list.
  it("drops a site's stories, keeps those asked for, and counts down", () => {
    let s = appendPage(emptyStories('unread|'), {
      stories: [
        card('a', { siteId: 'x' }),
        card('b', { siteId: 'y' }),
        card('c', { siteId: 'x' }),
        card('d', { siteId: 'x', read: true }),
        card('e', { siteId: 'x' }),
      ],
      nextCursor: { publishedAt: 1, id: 'e' },
      unreadCount: 9,
    });
    s = dropSites(s, new Set(['x']), new Set(['a']));
    expect(s.list.map((c) => c.id)).toEqual(['a', 'b']);
    // c and e were unread; d was read already.
    expect(s.unreadCount).toBe(7);
    expect(s.startCount).toBe(7);
    expect(dropSites(s, new Set(['zzz']), new Set())).toBe(s);
  });
});
