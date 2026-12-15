import { describe, expect, it } from 'vitest';
import type { Spread } from '../../../shared/reader/layout';
import type { StoryCard } from '../../../shared/reader/types';
import {
  placedCells,
  spreadCells,
  type FrozenLayouts,
} from '../../../client/reader/spreadCells';
import { card, comic, visual } from './cards';

function spread(cards: StoryCard[]): Spread {
  const t = (['one', 'two', 'three', 'four'] as const)[cards.length - 1]!;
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
      ['a', 'wide', '1 / 13', '1 / 7'],
    ]);
    expect(placed(spread([comic('c', 800, 1000)]))).toEqual([
      ['c', 'comic', '1 / 13', '1 / 7'],
    ]);
  });

  it('two stories split the page in equal columns', () => {
    expect(placed(spread([comic('c', 740, 400), visual('v')]))).toEqual([
      ['c', 'comic', '1 / 7', '1 / 7'],
      ['v', 'big', '7 / 13', '1 / 7'],
    ]);
  });

  it('a comic with others: the comic left, the hero, then a column', () => {
    expect(
      placed(spread([card('a'), comic('c', 740, 400), card('b')])),
    ).toEqual([
      ['c', 'comic', '1 / 5', '1 / 7'],
      ['a', 'big', '5 / 10', '1 / 7'],
      ['b', 'col', '10 / 13', '1 / 7'],
    ]);
  });

  it('the hero is the first visual story and alternates sides', () => {
    const s = spread([card('a'), visual('v'), card('b')]);
    expect(placed(s, 0)).toEqual([
      ['v', 'big', '1 / 8', '1 / 7'],
      ['a', 'side', '8 / 13', '1 / 4'],
      ['b', 'side', '8 / 13', '4 / 7'],
    ]);
    expect(placed(s, 1)).toEqual([
      ['v', 'big', '6 / 13', '1 / 7'],
      ['a', 'side', '1 / 6', '1 / 4'],
      ['b', 'side', '1 / 6', '4 / 7'],
    ]);
  });

  it('every third page of four leads with a wide hero over three', () => {
    const s = spread([pic('a'), pic('b'), pic('c'), pic('d')]);
    expect(placed(s, 2)).toEqual([
      ['a', 'wide', '1 / 13', '1 / 5'],
      ['b', 'side', '1 / 5', '5 / 7'],
      ['c', 'side', '5 / 9', '5 / 7'],
      ['d', 'side', '9 / 13', '5 / 7'],
    ]);
  });

  it('places every story once', () => {
    const cards = [card('a'), card('b'), card('c'), card('d')];
    for (let p = 0; p < 6; p++)
      expect(
        spreadCells(spread(cards), p)
          .map((c) => c.card.id)
          .sort(),
      ).toEqual(['a', 'b', 'c', 'd']);
  });

  // Feedback 2026-12-15: three picture stories stacked in one column beside a
  // text-only hero left most of the page empty.
  it('a story with a picture leads, never a text-only story beside it', () => {
    const s = spread([pic('a'), card('t'), pic('b'), pic('c')]);
    expect(placed(s, 1)[0]).toEqual(['a', 'big', '6 / 13', '1 / 7']);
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
      ['a', 'col', '1 / 7', '1 / 4'],
      ['b', 'col', '7 / 13', '1 / 4'],
      ['c', 'col', '1 / 7', '4 / 7'],
      ['d', 'col', '7 / 13', '4 / 7'],
    ]);
    expect(placed(spread([card('a'), card('b'), card('c')]))).toEqual([
      ['a', 'col', '1 / 5', '1 / 7'],
      ['b', 'col', '5 / 9', '1 / 7'],
      ['c', 'col', '9 / 13', '1 / 7'],
    ]);
  });

  it('a portrait picture never leads the wide page', () => {
    const s = spread([pic('tall', 600, 900), card('b'), card('c'), card('d')]);
    expect(placed(s, 2)[0]).toEqual(['tall', 'big', '1 / 8', '1 / 7']);
  });

  it('of two stories, the one with a picture gets the wider column', () => {
    expect(placed(spread([card('t'), pic('p')]))).toEqual([
      ['t', 'col', '1 / 6', '1 / 7'],
      ['p', 'big', '6 / 13', '1 / 7'],
    ]);
  });

  it('a page keeps its layout once on screen, as its pictures arrive', () => {
    const frozen: FrozenLayouts = new Map();
    const pending = (id: string) =>
      card(id, {
        image: { src: `https://pub/${id}.jpg`, w: null, h: null },
        imageState: 'pending',
      });
    const before = spread([pending('a'), pic('b'), card('c')]);
    const first = placedCells(before, 0, frozen, true).map((c) => c.card.id);
    // "a" turns out portrait: unfrozen, "b" would now lead.
    const after = spread([pic('a', 600, 900), pic('b'), card('c')]);
    expect(spreadCells(after, 0)[0]?.card.id).toBe('b');
    const kept = placedCells(after, 0, frozen, true);
    expect(kept.map((c) => c.card.id)).toEqual(first);
    // The cards themselves are the new ones.
    expect(kept.find((c) => c.card.id === 'a')?.card.imageState).toBe('ready');
  });

  it('a page not yet seen follows its pictures', () => {
    const frozen: FrozenLayouts = new Map();
    const s = spread([pic('a', 600, 900), pic('b'), card('c')]);
    placedCells(s, 0, frozen, false);
    expect(frozen.size).toBe(0);
  });
});
