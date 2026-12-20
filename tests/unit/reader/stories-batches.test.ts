import { describe, expect, it } from 'vitest';
import {
  appendPage,
  emptyStories,
  nextBatch,
  storiesTotal,
} from '../../../client/reader/storiesState';
import { engageBatch, whyText } from '../../../client/reader/storyCard';
import { card } from './cards';

const ranked = (ids: string[], more: boolean) => ({
  stories: ids.map((id) => card(id)),
  nextCursor: null,
  unreadCount: 100,
  ranked: true,
  more,
});

describe('ranked batches', () => {
  it('a ranked page ends the list for now, tags its cards with the batch, and says if more is left', () => {
    const s = appendPage(emptyStories('unread|#0'), ranked(['a', 'b'], true));
    expect(s.done).toBe(true);
    expect(s.more).toBe(true);
    expect(s.ranked).toBe(true);
    expect(s.batch).toBe(1);
    expect(s.list.map((c) => c.batch)).toEqual([1, 1]);
    expect(storiesTotal(s)).toBe(2);
  });

  it('nextBatch opens the list again; the next page appends as batch 2', () => {
    let s = appendPage(emptyStories('unread|#0'), ranked(['a', 'b'], true));
    s = nextBatch(s);
    expect(s.done).toBe(false);
    s = appendPage(s, ranked(['c'], false));
    expect(s.list.map((c) => [c.id, c.batch])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 2],
    ]);
    expect(s.more).toBe(false);
  });

  it('nextBatch does nothing when no more is left', () => {
    const s = appendPage(emptyStories('unread|#0'), ranked(['a'], false));
    expect(nextBatch(s)).toBe(s);
  });

  it('a plain page is not ranked and has no batch', () => {
    const s = appendPage(emptyStories('unread|#0'), {
      stories: [card('a')],
      nextCursor: null,
      unreadCount: 1,
      ranked: false,
      more: false,
    });
    expect(s.ranked).toBe(false);
    expect(s.list[0]!.batch).toBeUndefined();
  });
});

describe('whyText', () => {
  it('says why in plain words', () => {
    expect(whyText({ kind: 'sites', n: 4 })).toBe('4 of your sites');
    expect(whyText({ kind: 'interest', title: 'Rivian ships the R2' })).toBe(
      'Because you read "Rivian ships the R2"',
    );
    expect(whyText({ kind: 'explore' })).toBe('Outside your usual');
    expect(whyText({ kind: 'older' })).toBe('Older');
  });
});

describe('engageBatch (review I5)', () => {
  it('a ranked card reports its batch; an older one and a plain one report none', () => {
    expect(
      engageBatch({ ...card('a'), batch: 2, why: { kind: 'explore' } }),
    ).toBe(2);
    expect(engageBatch({ ...card('b'), batch: 2 })).toBe(2);
    expect(
      engageBatch({ ...card('c'), batch: 2, why: { kind: 'older' } }),
    ).toBeUndefined();
    expect(engageBatch(card('d'))).toBeUndefined();
  });
});
