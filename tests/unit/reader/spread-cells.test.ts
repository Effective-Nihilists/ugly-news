import { describe, expect, it } from 'vitest';
import type { Spread } from '../../../shared/reader/layout';
import type { StoryCard } from '../../../shared/reader/types';
import { spreadCells } from '../../../client/reader/spreadCells';
import { card, comic, visual } from './cards';

function spread(cards: StoryCard[]): Spread {
  const t = (['one', 'two', 'three', 'four'] as const)[cards.length - 1]!;
  return { template: t, cards };
}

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
    const s = spread([card('a'), card('b'), card('c'), card('d')]);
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
});
