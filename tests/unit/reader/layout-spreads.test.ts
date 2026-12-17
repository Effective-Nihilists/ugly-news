import { describe, expect, it } from 'vitest';
import {
  packSpreads,
  PHONE_PAGE_ROOM,
  PHONE_TEXT_SLOTS,
  settledSpreads,
} from '../../../shared/reader/layout';
import { card, comic, visual } from './cards';

const ids = (cs: { id: string }[]) => cs.map((c) => c.id);

describe('packSpreads', () => {
  it('packSpreads never puts more than five on a page and keeps order', () => {
    const cards = Array.from({ length: 23 }, (_, i) =>
      i % 3 === 0 ? visual(`s${i}`) : card(`s${i}`),
    );
    const spreads = packSpreads(cards);
    for (const s of spreads) {
      expect(s.cards.length).toBeGreaterThan(0);
      expect(s.cards.length).toBeLessThanOrEqual(5);
      expect(s.template).toBe(
        (['one', 'two', 'three', 'four', 'five'] as const)[s.cards.length - 1],
      );
    }
    expect(spreads.flatMap((s) => ids(s.cards))).toEqual(ids(cards));
  });

  it('a tall comic gets a page to itself, after the page it came up in', () => {
    const spreads = packSpreads([
      card('a'),
      comic('tall', 800, 900),
      card('b'),
      comic('unknown', 0, 0),
      card('c'),
    ]);
    expect(spreads.map((s) => ids(s.cards))).toEqual([
      ['a', 'b', 'c'],
      ['tall'],
      ['unknown'],
    ]);
    expect(spreads[1]!.template).toBe('one');
    // First in the list, there is no page to wait for.
    expect(
      packSpreads([comic('tall', 800, 900), card('a')]).map((s) =>
        ids(s.cards),
      ),
    ).toEqual([['tall'], ['a']]);
  });

  // Feedback 2026-12-15: a tall comic cut the page before it to two stories.
  it('a tall comic never cuts a page short', () => {
    const cs = [
      card('a'),
      card('b'),
      comic('tall', 800, 900),
      ...['c', 'd', 'e', 'f'].map((id) => card(id)),
    ];
    expect(packSpreads(cs).map((s) => ids(s.cards))).toEqual([
      ['a', 'b', 'c', 'd', 'e'],
      ['tall'],
      ['f'],
    ]);
  });

  it('a wide comic strip shares a page, taking two places', () => {
    const spreads = packSpreads([
      comic('strip', 1200, 400),
      card('a'),
      card('b'),
    ]);
    expect(spreads.map((s) => ids(s.cards))).toEqual([['strip', 'a', 'b']]);
    expect(
      packSpreads([
        comic('strip', 1200, 400),
        ...['a', 'b', 'c', 'd'].map((id) => card(id)),
      ]).map((s) => ids(s.cards)),
    ).toEqual([['strip', 'a', 'b', 'c'], ['d']]);
  });

  // Feedback 2026-12-15: pages of two or three left the screen empty.
  it('five stories to a page, with or without pictures', () => {
    expect(
      packSpreads(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => card(id))).map(
        (s) => ids(s.cards),
      ),
    ).toEqual([['a', 'b', 'c', 'd', 'e'], ['f']]);
    expect(
      packSpreads([
        visual('v1'),
        visual('v2'),
        visual('v3'),
        card('a'),
        card('b'),
        card('c'),
      ]).map((s) => ids(s.cards)),
    ).toEqual([['v1', 'v2', 'v3', 'a', 'b'], ['c']]);
  });

  it('an empty list has no pages', () => expect(packSpreads([])).toEqual([]));
});

describe('settledSpreads', () => {
  const pages = (cs: Parameters<typeof settledSpreads>[0], done: boolean) =>
    settledSpreads(cs, done).map((s) => ids(s.cards));

  it('a finished list shows every page, the partial last one too', () => {
    const cs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => card(id));
    expect(pages(cs, true)).toEqual([['a', 'b', 'c', 'd', 'e'], ['f']]);
  });

  it('while more are coming, a partly filled last page is held back', () => {
    const cs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => card(id));
    expect(pages(cs, false)).toEqual([['a', 'b', 'c', 'd', 'e']]);
    expect(pages([card('a'), visual('v')], false)).toEqual([]);
    expect(pages([], false)).toEqual([]);
  });

  it('a full last page, or a tall comic alone, is already closed', () => {
    expect(
      pages(
        [card('a'), card('b'), card('c'), comic('strip', 1200, 400)],
        false,
      ),
    ).toEqual([['a', 'b', 'c', 'strip']]);
    expect(pages([comic('tall', 800, 900)], false)).toEqual([['tall']]);
    // A tall comic waits with the open page it came up in.
    expect(pages([card('a'), comic('tall', 800, 900)], false)).toEqual([]);
    const full = [
      card('a'),
      comic('tall', 800, 900),
      ...['b', 'c', 'd', 'e'].map((id) => card(id)),
    ];
    expect(pages(full, false)).toEqual([['a', 'b', 'c', 'd', 'e'], ['tall']]);
  });

  it('pages shown before more stories arrive never change after', () => {
    const first = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => card(id));
    const more = [...first, visual('v'), card('g'), card('h')];
    const before = pages(first, false);
    expect(pages(more, false).slice(0, before.length)).toEqual(before);
    expect(pages(more, true).slice(0, before.length)).toEqual(before);
  });
});

describe('phone pages', () => {
  const phone = (cs: Parameters<typeof packSpreads>[0]) =>
    packSpreads(cs, PHONE_PAGE_ROOM).map((s) => ids(s.cards));

  it('hold three stories, a wide comic taking two', () => {
    expect(phone(['a', 'b', 'c', 'd'].map((id) => visual(id)))).toEqual([
      ['a', 'b', 'c'],
      ['d'],
    ]);
    expect(
      phone([comic('strip', 1200, 400), card('a'), card('b'), visual('v')]),
    ).toEqual([
      ['strip', 'a'],
      ['b', 'v'],
    ]);
  });

  const phoneText = (cs: Parameters<typeof packSpreads>[0]) =>
    packSpreads(cs, PHONE_PAGE_ROOM, {
      textOnlySlots: PHONE_TEXT_SLOTS,
    }).map((s) => ids(s.cards));

  it('hold four stories with no pictures, three with', () => {
    const text = ['a', 'b', 'c', 'd', 'e'].map((id) => card(id));
    expect(phoneText(text)).toEqual([['a', 'b', 'c', 'd'], ['e']]);
    // A picture that failed counts as none.
    const failed = card('f', {
      image: { src: 'https://img/f.jpg', w: 800, h: 600 },
      imageState: 'failed',
    });
    expect(phoneText([failed, ...text.slice(0, 3)])).toEqual([
      ['f', 'a', 'b', 'c'],
    ]);
    // One picture on the page: three stories.
    expect(phoneText([visual('v'), ...text])).toEqual([
      ['v', 'a', 'b'],
      ['c', 'd', 'e'],
    ]);
  });

  it('keep the pages already reached when a picture fails', () => {
    const pending = (id: string) =>
      card(id, {
        image: { src: `https://img/${id}.jpg`, w: 800, h: 600 },
        imageState: 'pending',
      });
    const before = [pending('p'), card('a'), card('b'), card('c'), card('d')];
    const opts = { textOnlySlots: PHONE_TEXT_SLOTS };
    const shown = packSpreads(before, PHONE_PAGE_ROOM, opts).map((s) =>
      ids(s.cards),
    );
    expect(shown).toEqual([
      ['p', 'a', 'b'],
      ['c', 'd'],
    ]);
    // p's picture fails while its page is on screen: unpinned, the page
    // would take c too; pinned, it stays as it was, and the rest pack after.
    const after = [
      card('p', { image: before[0]!.image, imageState: 'failed' }),
      ...before.slice(1),
    ];
    expect(
      packSpreads(after, PHONE_PAGE_ROOM, opts).map((s) => ids(s.cards)),
    ).toEqual([['p', 'a', 'b', 'c'], ['d']]);
    expect(
      packSpreads(after, PHONE_PAGE_ROOM, {
        ...opts,
        pinned: [shown[0]!],
      }).map((s) => ids(s.cards)),
    ).toEqual([
      ['p', 'a', 'b'],
      ['c', 'd'],
    ]);
    // A pinned story that left the list leaves its page; an emptied page goes.
    expect(
      settledSpreads(after.slice(3), true, PHONE_PAGE_ROOM, {
        ...opts,
        pinned: [['p', 'a', 'b'], ['c']],
      }).map((s) => ids(s.cards)),
    ).toEqual([['c'], ['d']]);
  });

  it('hold back the open page while more are coming', () => {
    const cs = ['a', 'b', 'c', 'd'].map((id) => card(id));
    expect(
      settledSpreads(cs, false, PHONE_PAGE_ROOM).map((s) => ids(s.cards)),
    ).toEqual([['a', 'b', 'c']]);
  });
});
