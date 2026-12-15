import { describe, expect, it } from 'vitest';
import { packSpreads } from '../../../shared/reader/layout';
import { card, comic, visual } from './cards';

const ids = (cs: { id: string }[]) => cs.map((c) => c.id);

describe('packSpreads', () => {
  it('packSpreads never puts more than four on a page and keeps order', () => {
    const cards = Array.from({ length: 23 }, (_, i) =>
      i % 3 === 0 ? visual(`s${i}`) : card(`s${i}`),
    );
    const spreads = packSpreads(cards);
    for (const s of spreads) {
      expect(s.cards.length).toBeGreaterThan(0);
      expect(s.cards.length).toBeLessThanOrEqual(4);
      expect(s.template).toBe(
        (['one', 'two', 'three', 'four'] as const)[s.cards.length - 1],
      );
    }
    expect(spreads.flatMap((s) => ids(s.cards))).toEqual(ids(cards));
  });

  it('a tall comic gets a page to itself', () => {
    const spreads = packSpreads([
      card('a'),
      comic('tall', 800, 900),
      card('b'),
      comic('unknown', 0, 0),
      card('c'),
    ]);
    expect(spreads.map((s) => ids(s.cards))).toEqual([
      ['a'],
      ['tall'],
      ['b'],
      ['unknown'],
      ['c'],
    ]);
    expect(spreads[1]!.template).toBe('one');
  });

  it('a wide comic strip shares a page like a visual story', () => {
    const spreads = packSpreads([
      comic('strip', 1200, 400),
      card('a'),
      card('b'),
    ]);
    expect(spreads.map((s) => ids(s.cards))).toEqual([['strip', 'a', 'b']]);
  });

  it('news fills four to a page, visual stories take more room', () => {
    expect(
      packSpreads(['a', 'b', 'c', 'd', 'e'].map((id) => card(id))).map((s) =>
        ids(s.cards),
      ),
    ).toEqual([['a', 'b', 'c', 'd'], ['e']]);
    expect(
      packSpreads([visual('v1'), visual('v2'), visual('v3')]).map((s) =>
        ids(s.cards),
      ),
    ).toEqual([['v1', 'v2'], ['v3']]);
    expect(
      packSpreads([visual('v'), card('a'), card('b'), card('c')]).map((s) =>
        ids(s.cards),
      ),
    ).toEqual([['v', 'a', 'b'], ['c']]);
  });

  it('an empty list has no pages', () => expect(packSpreads([])).toEqual([]));
});
