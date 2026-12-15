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
 * pages marks all of them. A page is kept unread when its first story's id is
 * in `keptUnread`: ids, not positions, because pages re-pack when more stories
 * load or a comic's size arrives.
 */
export function desktopMarks(
  from: number,
  to: number,
  spreads: Spread[],
  keptUnread: Set<string>,
): string[] {
  const ids: string[] = [];
  for (let p = Math.max(from, 0); p < to && p < spreads.length; p++) {
    const cards = spreads[p]!.cards;
    if (cards[0] && keptUnread.has(cards[0].id)) continue;
    for (const c of cards) if (!c.read) ids.push(c.id);
  }
  return ids;
}
