import { describe, expect, it } from 'vitest';
import type { Spread } from '../../../shared/reader/layout';
import type { StoryCard } from '../../../shared/reader/types';
import {
  phoneCells,
  placedCells,
  spreadCells,
  type FrozenLayouts,
} from '../../../client/reader/spreadCells';
import { card, comic, visual } from './cards';

function spread(cards: StoryCard[]): Spread {
  const t = (['one', 'two', 'three', 'four', 'five'] as const)[
    cards.length - 1
  ]!;
  return { template: t, cards };
}

/** A news story (long text) with a picture of this size. */
const pic = (id: string, w = 1200, h = 800): StoryCard =>
  card(id, {
    image: { src: `https://img/${id}.webp`, w, h },
    imageState: 'ready',
  });

const placed = (s: Spread, page = 0) =>
  spreadCells(s, page).map((c) => [c.card.id, c.kind, c.column, c.row]);

describe('spreadCells', () => {
  it('one story fills the page: wide, or a comic shown whole', () => {
    expect(placed(spread([card('a')]))).toEqual([
      ['a', 'wide', '1 / 13', '1 / 13'],
    ]);
    expect(placed(spread([comic('c', 800, 1000)]))).toEqual([
      ['c', 'comic', '1 / 13', '1 / 13'],
    ]);
  });

  it('two stories split the page in equal columns', () => {
    expect(placed(spread([comic('c', 740, 400), visual('v')]))).toEqual([
      ['c', 'comic', '1 / 7', '1 / 13'],
      ['v', 'big', '7 / 13', '1 / 13'],
    ]);
  });

  it('a comic with others: the comic left, the rest under it, the lead right', () => {
    expect(
      placed(spread([card('a'), comic('c', 740, 400), card('b')])),
    ).toEqual([
      ['c', 'comic', '1 / 7', '1 / 7'],
      ['b', 'side', '1 / 7', '7 / 13'],
      ['a', 'big', '7 / 13', '1 / 13'],
    ]);
    expect(
      placed(spread([card('a'), comic('c', 740, 400), card('b'), card('d')])),
    ).toEqual([
      ['c', 'comic', '1 / 7', '1 / 7'],
      ['b', 'side', '1 / 7', '7 / 10'],
      ['d', 'side', '1 / 7', '10 / 13'],
      ['a', 'big', '7 / 13', '1 / 13'],
    ]);
  });

  it('the hero is the first visual story and alternates sides', () => {
    const s = spread([card('a'), visual('v'), card('b')]);
    expect(placed(s, 0)).toEqual([
      ['v', 'big', '1 / 8', '1 / 13'],
      ['a', 'side', '8 / 13', '1 / 7'],
      ['b', 'side', '8 / 13', '7 / 13'],
    ]);
    expect(placed(s, 1)).toEqual([
      ['v', 'big', '6 / 13', '1 / 13'],
      ['a', 'side', '1 / 6', '1 / 7'],
      ['b', 'side', '1 / 6', '7 / 13'],
    ]);
  });

  it('every third page of four or five leads with a wide hero over a row', () => {
    const s = spread([pic('a'), pic('b'), pic('c'), pic('d')]);
    expect(placed(s, 2)).toEqual([
      ['a', 'wide', '1 / 13', '1 / 9'],
      ['b', 'col', '1 / 5', '9 / 13'],
      ['c', 'col', '5 / 9', '9 / 13'],
      ['d', 'col', '9 / 13', '9 / 13'],
    ]);
    const five = spread([pic('a'), card('b'), card('c'), card('d'), card('e')]);
    expect(placed(five, 2).slice(1)).toEqual([
      ['b', 'col', '1 / 4', '9 / 13'],
      ['c', 'col', '4 / 7', '9 / 13'],
      ['d', 'col', '7 / 10', '9 / 13'],
      ['e', 'col', '10 / 13', '9 / 13'],
    ]);
  });

  // Feedback 2026-12-15: "you can show more than 2 articles at a time".
  it('five stories: the lead, and four stacked evenly beside it', () => {
    const s = spread([pic('a'), card('b'), pic('c'), card('d'), card('e')]);
    expect(placed(s, 0)).toEqual([
      ['a', 'big', '1 / 8', '1 / 13'],
      ['b', 'side', '8 / 13', '1 / 4'],
      ['c', 'side', '8 / 13', '4 / 7'],
      ['d', 'side', '8 / 13', '7 / 10'],
      ['e', 'side', '8 / 13', '10 / 13'],
    ]);
  });

  it('five stories with no pictures: three over two', () => {
    const s = spread([card('a'), card('b'), card('c'), card('d'), card('e')]);
    expect(placed(s)).toEqual([
      ['a', 'col', '1 / 5', '1 / 7'],
      ['b', 'col', '5 / 9', '1 / 7'],
      ['c', 'col', '9 / 13', '1 / 7'],
      ['d', 'col', '1 / 7', '7 / 13'],
      ['e', 'col', '7 / 13', '7 / 13'],
    ]);
  });

  it('places every story once', () => {
    for (const n of [1, 2, 3, 4, 5]) {
      const cards = ['a', 'b', 'c', 'd', 'e']
        .slice(0, n)
        .map((id, j) => (j === 1 ? pic(id) : card(id)));
      for (let p = 0; p < 6; p++)
        expect(
          spreadCells(spread(cards), p)
            .map((c) => c.card.id)
            .sort(),
        ).toEqual(cards.map((c) => c.id));
    }
  });

  // Feedback 2026-12-15: three picture stories stacked in one column beside a
  // text-only hero left most of the page empty.
  it('a story with a picture leads, never a text-only story beside it', () => {
    const s = spread([pic('a'), card('t'), pic('b'), pic('c')]);
    expect(placed(s, 1)[0]).toEqual(['a', 'big', '6 / 13', '1 / 13']);
    const textFirst = spread([card('t'), pic('a'), pic('b'), pic('c')]);
    expect(placed(textFirst, 1)[0]?.[0]).toBe('a');
  });

  it('a landscape picture leads before a portrait one', () => {
    const s = spread([
      pic('tall', 600, 900),
      pic('wide', 1200, 700),
      card('t'),
    ]);
    expect(placed(s, 0)[0]?.[0]).toBe('wide');
  });

  it('a page with no pictures splits into equal text cells', () => {
    expect(
      placed(spread([card('a'), card('b'), card('c'), card('d')])),
    ).toEqual([
      ['a', 'col', '1 / 7', '1 / 7'],
      ['b', 'col', '7 / 13', '1 / 7'],
      ['c', 'col', '1 / 7', '7 / 13'],
      ['d', 'col', '7 / 13', '7 / 13'],
    ]);
    expect(placed(spread([card('a'), card('b'), card('c')]))).toEqual([
      ['a', 'col', '1 / 5', '1 / 13'],
      ['b', 'col', '5 / 9', '1 / 13'],
      ['c', 'col', '9 / 13', '1 / 13'],
    ]);
  });

  it('a portrait picture never leads the wide page', () => {
    const s = spread([pic('tall', 600, 900), card('b'), card('c'), card('d')]);
    expect(placed(s, 2)[0]).toEqual(['tall', 'big', '1 / 8', '1 / 13']);
  });

  it('of two stories, the one with a picture gets the wider column', () => {
    expect(placed(spread([card('t'), pic('p')]))).toEqual([
      ['t', 'col', '1 / 6', '1 / 13'],
      ['p', 'big', '6 / 13', '1 / 13'],
    ]);
  });

  it('a page keeps its layout once on screen, as its pictures arrive', () => {
    const frozen: FrozenLayouts = new Map();
    // A picture of unknown size counts as square, so it may lead.
    const unsized = (id: string) =>
      card(id, {
        image: { src: `https://pub/${id}.jpg`, w: null, h: null },
        imageState: 'ready',
      });
    const before = spread([unsized('a'), pic('b'), card('c')]);
    const first = placedCells(before, 0, frozen, true).map((c) => c.card.id);
    expect(first[0]).toBe('a');
    // "a" turns out portrait: unfrozen, "b" would now lead.
    const after = spread([pic('a', 600, 900), pic('b'), card('c')]);
    expect(spreadCells(after, 0)[0]?.card.id).toBe('b');
    const kept = placedCells(after, 0, frozen, true);
    expect(kept.map((c) => c.card.id)).toEqual(first);
    // The cards themselves are the new ones.
    expect(kept.find((c) => c.card.id === 'a')?.card.imageState).toBe('ready');
  });

  it('a ready picture leads before one still being made', () => {
    const pending = card('p', {
      image: { src: 'https://pub/p.jpg', w: 1200, h: 800 },
      imageState: 'pending',
    });
    expect(placed(spread([pending, pic('b'), card('c')]))[0]?.[0]).toBe('b');
    expect(onPhone(spread([pending, pic('b'), card('c')]))[0]?.[0]).toBe('b');
    // With no ready picture, the pending one still leads.
    expect(placed(spread([pending, card('b'), card('c')]))[0]?.[0]).toBe('p');
  });

  it('a page not yet seen follows its pictures', () => {
    const frozen: FrozenLayouts = new Map();
    const s = spread([pic('a', 600, 900), pic('b'), card('c')]);
    placedCells(s, 0, frozen, false);
    expect(frozen.size).toBe(0);
  });
});

const onPhone = (s: Spread) =>
  phoneCells(s).map((c) => [c.card.id, c.kind, c.column, c.row]);

describe('phoneCells', () => {
  it('one story fills the phone page', () => {
    expect(onPhone(spread([pic('a')]))).toEqual([
      ['a', 'big', '1 / 13', '1 / 13'],
    ]);
    expect(onPhone(spread([comic('c', 800, 1000)]))[0]?.[1]).toBe('comic');
  });

  it('the lead picture on top, the rest stacked under it', () => {
    expect(onPhone(spread([card('a'), pic('b'), card('c')]))).toEqual([
      ['b', 'big', '1 / 13', '1 / 7'],
      ['a', 'side', '1 / 13', '7 / 10'],
      ['c', 'side', '1 / 13', '10 / 13'],
    ]);
    expect(onPhone(spread([pic('a'), card('b')]))).toEqual([
      ['a', 'big', '1 / 13', '1 / 9'],
      ['b', 'side', '1 / 13', '9 / 13'],
    ]);
  });

  it('two pictures share the page in halves', () => {
    expect(onPhone(spread([pic('a'), pic('b')]))).toEqual([
      ['a', 'big', '1 / 13', '1 / 7'],
      ['b', 'big', '1 / 13', '7 / 13'],
    ]);
  });

  it('a comic leads, with the other story under it', () => {
    // A wide strip takes the rows its shape needs, the story the rest.
    expect(onPhone(spread([card('a'), comic('c', 740, 400)]))).toEqual([
      ['c', 'comic', '1 / 13', '1 / 6'],
      ['a', 'side', '1 / 13', '6 / 13'],
    ]);
    // A taller strip (h/w 0.77) needs 7 rows.
    expect(onPhone(spread([card('a'), comic('c', 600, 460)]))[0]?.[3]).toBe(
      '1 / 8',
    );
  });

  // The owner asked how stories without pictures look: they share the page
  // evenly instead of each taking a whole screen.
  it('stories with no pictures share the page evenly', () => {
    expect(onPhone(spread([card('a'), card('b'), card('c')]))).toEqual([
      ['a', 'col', '1 / 13', '1 / 5'],
      ['b', 'col', '1 / 13', '5 / 9'],
      ['c', 'col', '1 / 13', '9 / 13'],
    ]);
    expect(
      onPhone(spread([card('a'), card('b'), card('c'), card('d')])).map(
        (c) => c[3],
      ),
    ).toEqual(['1 / 4', '4 / 7', '7 / 10', '10 / 13']);
  });

  it('placedCells uses the phone layout when asked', () => {
    const s = spread([card('a'), card('b')]);
    expect(placedCells(s, 0, new Map(), false, true)).toEqual(phoneCells(s));
  });
});
