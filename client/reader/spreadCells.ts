// Where each story of a computer page sits, on a 12-column, 6-row grid, as in
// the owner's mockup (Desktop.dc.html). Pure, so it tests without React.
import type { Spread } from '../../shared/reader/layout';
import type { StoryCard } from '../../shared/reader/types';

/**
 * How a cell is drawn: `big` picture over text, `side` picture beside text,
 * `col` a narrow column, `wide` a big picture beside large text, `comic` the
 * whole comic under its headline.
 */
export type CellKind = 'big' | 'side' | 'col' | 'wide' | 'comic';

export interface Cell {
  card: StoryCard;
  kind: CellKind;
  /** CSS `grid-column`. */
  column: string;
  /** CSS `grid-row`. */
  row: string;
}

const span = (from: number, to: number) => `${from} / ${to}`;
const FULL_ROWS = span(1, 7);

/** `pageIndex` (0-based) alternates the layout from page to page. */
export function spreadCells(spread: Spread, pageIndex: number): Cell[] {
  const cards = spread.cards;
  const isComic = (c: StoryCard) => c.layout === 'comic';
  const out: Cell[] = [];
  const put = (card: StoryCard, column: string, row: string, kind: CellKind) =>
    out.push({ card, kind, column, row });

  if (cards.length === 1) {
    const c = cards[0]!;
    put(c, span(1, 13), FULL_ROWS, isComic(c) ? 'comic' : 'wide');
    return out;
  }
  if (cards.length === 2 || cards.every(isComic)) {
    const w = 12 / cards.length;
    cards.forEach((c, j) => {
      put(
        c,
        span(j * w + 1, (j + 1) * w + 1),
        FULL_ROWS,
        isComic(c) ? 'comic' : 'big',
      );
    });
    return out;
  }

  const comic = cards.find(isComic);
  const others = cards.filter((c) => c !== comic);
  const hero = others.find((c) => c.layout === 'visual') ?? others[0]!;
  const rest = others.filter((c) => c !== hero);
  const h = 6 / rest.length;
  const row = (j: number) => span(j * h + 1, (j + 1) * h + 1);

  if (comic) {
    put(comic, span(1, 5), FULL_ROWS, 'comic');
    put(hero, span(5, 10), FULL_ROWS, 'big');
    rest.forEach((c, j) => {
      put(c, span(10, 13), row(j), 'col');
    });
    return out;
  }
  if (pageIndex % 3 === 2 && cards.length === 4) {
    put(hero, span(1, 13), span(1, 5), 'wide');
    rest.forEach((c, j) => {
      put(c, span(j * 4 + 1, j * 4 + 5), span(5, 7), 'side');
    });
    return out;
  }
  const left = pageIndex % 2 === 0;
  put(hero, left ? span(1, 8) : span(6, 13), FULL_ROWS, 'big');
  rest.forEach((c, j) => {
    put(c, left ? span(8, 13) : span(1, 6), row(j), 'side');
  });
  return out;
}
