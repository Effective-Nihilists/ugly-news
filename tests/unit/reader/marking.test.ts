import { describe, expect, it } from 'vitest';
import { desktopMarks, phoneMarks } from '../../../client/reader/marking';
import type { Spread } from '../../../shared/reader/layout';
import {
  formatUnreadCount,
  UNREAD_COUNT_CAP,
} from '../../../shared/reader/marks';
import { card } from './cards';

const list = ['a', 'b', 'c', 'd', 'e'].map((id) => card(id));

describe('phoneMarks', () => {
  it('swiping forward past a story marks only that story', () =>
    expect(phoneMarks(2, 3, list)).toEqual([list[2]!.id]));

  it('moving back, landing to first story and filter changes mark nothing', () => {
    expect(phoneMarks(3, 2, list)).toEqual([]);
    expect(phoneMarks(0, -1, list)).toEqual([]);
    expect(phoneMarks(-1, 0, list)).toEqual([]);
    // A filter change lands on the first story of a new list: index 0, never forward by one.
    expect(phoneMarks(4, 0, list)).toEqual([]);
    expect(phoneMarks(2, 2, list)).toEqual([]);
  });

  it('a jump of more than one is not a swipe and marks nothing', () =>
    expect(phoneMarks(0, 3, list)).toEqual([]));

  it('does not re-mark a story that is already read', () => {
    const l = [card('a', { read: true }), card('b')];
    expect(phoneMarks(0, 1, l)).toEqual([]);
  });

  it('marks the last story when moving past the end', () =>
    expect(phoneMarks(4, 5, list)).toEqual(['e']));
});

describe('desktopMarks', () => {
  const spreads: Spread[] = [
    { template: 'two', cards: [card('a'), card('b')] },
    { template: 'one', cards: [card('c')] },
    {
      template: 'three',
      cards: [card('d'), card('e', { read: true }), card('f')],
    },
    { template: 'one', cards: [card('g')] },
  ];

  it('turning a desktop page marks every story on it unless kept unread', () => {
    expect(desktopMarks(0, 1, spreads, new Set<string>())).toEqual(['a', 'b']);
    expect(desktopMarks(0, 1, spreads, new Set(['a']))).toEqual([]);
    expect(desktopMarks(2, 3, spreads, new Set<string>())).toEqual(['d', 'f']);
    // Keeping is by the page's first story, not its position.
    expect(desktopMarks(0, 1, spreads, new Set(['b']))).toEqual(['a', 'b']);
  });

  it('a jump of several pages marks every page passed', () => {
    expect(desktopMarks(0, 3, spreads, new Set(['c']))).toEqual([
      'a',
      'b',
      'd',
      'f',
    ]);
    expect(desktopMarks(-1, 2, spreads, new Set<string>())).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('a kept page stays kept after the pages re-pack', () => {
    const repacked: Spread[] = [
      { template: 'one', cards: [card('a')] },
      { template: 'one', cards: [card('b')] },
      { template: 'one', cards: [card('c')] },
    ];
    // The page starting at 'c' was kept when it was page 1; now it is page 2.
    expect(desktopMarks(0, 3, repacked, new Set(['c']))).toEqual(['a', 'b']);
  });

  it('moving back or from the landing page to the first page marks nothing', () => {
    expect(desktopMarks(3, 1, spreads, new Set<string>())).toEqual([]);
    expect(desktopMarks(-1, 0, spreads, new Set<string>())).toEqual([]);
    expect(desktopMarks(1, 1, spreads, new Set<string>())).toEqual([]);
  });
});

describe('formatUnreadCount', () => {
  it('shows 999+ at the cap and the number below it', () => {
    expect(formatUnreadCount(UNREAD_COUNT_CAP)).toBe('999+');
    expect(formatUnreadCount(999)).toBe('999');
    expect(formatUnreadCount(0)).toBe('0');
  });
});
