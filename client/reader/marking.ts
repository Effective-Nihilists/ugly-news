// Which stories a move marks read. Pure so it tests without React. Only moving
// forward marks: moving back, opening the first story from the landing page and
// landing on a new list after a filter change never do. Stories already read are
// left out so a move sends no redundant ops.
import type { Spread } from '../../shared/reader/layout';
import type { StoryCard } from '../../shared/reader/types';

/** The landing page's index on both phone and computer. */
export const LANDING = -1;

/**
 * Phone: `from` and `to` are story indexes (−1 is the landing page). Swiping
 * forward by one past a story marks that story; any other move marks nothing.
 */
export function phoneMarks(
  from: number,
  to: number,
  list: StoryCard[],
): string[] {
  if (from < 0 || to !== from + 1) return [];
  const passed = list[from];
  return passed && !passed.read ? [passed.id] : [];
}

/**
 * Computer: `from` and `to` are page indexes (−1 is the landing page). Moving
 * forward marks every story on each page left behind, so a jump of several
 * pages marks all of them. (With read tracking off, the pager makes no marks
 * at all; the menu's switch replaced "Keep this page unread", 2026-12-15.)
 */
export function desktopMarks(
  from: number,
  to: number,
  spreads: Spread[],
): string[] {
  const ids: string[] = [];
  for (let p = Math.max(from, 0); p < to && p < spreads.length; p++) {
    for (const c of spreads[p]!.cards) if (!c.read) ids.push(c.id);
  }
  return ids;
}
