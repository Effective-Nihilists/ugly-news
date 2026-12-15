import { describe, expect, it } from 'vitest';
import type { ParsedItem } from '../../../server/reader/parseFeed';
import {
  guidHashOf,
  nextCheckDelayMs,
  nextUndatedSeen,
  normalizeStoryUrl,
  selectNewItems,
  urlHashOf,
} from '../../../server/reader/select';

const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function item(i: number, over: Partial<ParsedItem> = {}): ParsedItem {
  return {
    guid: `g${i}`,
    url: `https://example.com/post/${i}`,
    title: `Post ${i}`,
    author: null,
    publishedAt: NOW - i * HOUR,
    html: '',
    imageUrl: null,
    ...over,
  };
}

function items(n: number): ParsedItem[] {
  return Array.from({ length: n }, (_, i) => item(i));
}

const base = {
  existingGuidHashes: new Set<string>(),
  existingUrlHashes: new Set<string>(),
  dayCount: 0,
  now: NOW,
};

describe('selectNewItems', () => {
  it('keeps at most 25 per day, newest first', () => {
    const shuffled = items(40).reverse();
    const out = selectNewItems(shuffled, base);
    expect(out.length).toBe(25);
    expect(out[0]!.guid).toBe('g0');
    expect(out[24]!.guid).toBe('g24');
  });

  it('counts stories already saved today', () =>
    expect(selectNewItems(items(40), { ...base, dayCount: 20 }).length).toBe(
      5,
    ));

  it('saves nothing once the day is full', () =>
    expect(selectNewItems(items(5), { ...base, dayCount: 30 })).toEqual([]));

  it('skips items older than 30 days', () => {
    const out = selectNewItems(
      [
        item(1, { publishedAt: NOW - 31 * DAY }),
        item(2, { publishedAt: NOW - 29 * DAY }),
      ],
      base,
    );
    expect(out.map((i) => i.guid)).toEqual(['g2']);
  });

  it('treats undated items as new now', () => {
    const out = selectNewItems([item(1), item(2, { publishedAt: null })], base);
    expect(out.map((i) => i.guid)).toEqual(['g2', 'g1']);
  });

  it('skips known guids and known urls', () => {
    const list = items(4);
    const out = selectNewItems(list, {
      ...base,
      existingGuidHashes: new Set([guidHashOf(list[0]!.guid)]),
      existingUrlHashes: new Set([urlHashOf(list[1]!.url!)]),
    });
    expect(out.map((i) => i.guid)).toEqual(['g2', 'g3']);
  });

  it('a republished item with a new guid is not saved again', () => {
    const old = item(1);
    const republished = item(1, {
      guid: 'new-guid',
      url: `${old.url!}/?utm_source=rss#comments`,
    });
    const out = selectNewItems([republished], {
      ...base,
      existingGuidHashes: new Set([guidHashOf(old.guid)]),
      existingUrlHashes: new Set([urlHashOf(old.url!)]),
    });
    expect(out).toEqual([]);
  });

  it('keeps one of two items in the same feed with the same link', () => {
    const out = selectNewItems(
      [item(1), item(2, { url: 'https://example.com/post/1/' })],
      base,
    );
    expect(out.map((i) => i.guid)).toEqual(['g1']);
  });

  it('skips items with no link', () =>
    expect(selectNewItems([item(1, { url: null })], base)).toEqual([]));
});

describe('normalizeStoryUrl', () => {
  it('drops the fragment, utm params and the trailing slash', () => {
    expect(
      normalizeStoryUrl(
        'https://Example.com/a/b/?utm_source=x&id=3&utm_medium=y#top',
      ),
    ).toBe('https://example.com/a/b?id=3');
    expect(normalizeStoryUrl('https://example.com/')).toBe(
      'https://example.com',
    );
  });

  it('hashes equivalent links the same', () =>
    expect(urlHashOf('https://example.com/a/#x')).toBe(
      urlHashOf('https://example.com/a'),
    ));
});

describe('nextCheckDelayMs', () => {
  it('checks busy feeds hourly and quiet ones every 6 hours', () => {
    expect(nextCheckDelayMs(10)).toBe(3_600_000);
    expect(nextCheckDelayMs(2)).toBe(3_600_000);
    expect(nextCheckDelayMs(1)).toBe(10_800_000);
    expect(nextCheckDelayMs(0.3)).toBe(10_800_000);
    expect(nextCheckDelayMs(0.1)).toBe(21_600_000);
  });
});

describe('undated items', () => {
  const undated = (i: number) => item(i, { publishedAt: null });

  it('skips undated items already seen, even with no story left for them', () => {
    const out = selectNewItems([undated(1), undated(2), item(3)], {
      ...base,
      undatedSeen: new Set([guidHashOf('g1')]),
    });
    expect(out.map((i) => i.guid)).toEqual(['g2', 'g3']);
  });

  it('takes at most undatedLimit undated items, and any number of dated ones', () => {
    const list = [...Array.from({ length: 6 }, (_, i) => undated(i)), item(9)];
    const out = selectNewItems(list, { ...base, undatedLimit: 3 });
    expect(out.map((i) => i.guid)).toEqual(['g0', 'g1', 'g2', 'g9']);
  });

  it('remembers stored undated items, all of them on a first import, capped at 500', () => {
    const list = [undated(1), undated(2), item(3)];
    expect(
      nextUndatedSeen(list, {
        previous: ['old'],
        stored: new Set([guidHashOf('g2'), guidHashOf('g3')]),
        firstImport: false,
      }),
    ).toEqual([guidHashOf('g2'), 'old']);
    expect(
      nextUndatedSeen(list, {
        previous: [],
        stored: new Set(),
        firstImport: true,
      }),
    ).toEqual([guidHashOf('g1'), guidHashOf('g2')]);
    const many = Array.from({ length: 600 }, (_, i) => `h${i}`);
    const next = nextUndatedSeen([undated(1)], {
      previous: many,
      stored: new Set([guidHashOf('g1')]),
      firstImport: false,
    });
    expect(next).toHaveLength(500);
    expect(next[0]).toBe(guidHashOf('g1'));
  });
});
