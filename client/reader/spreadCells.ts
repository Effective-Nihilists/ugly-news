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

/** A story that shows a picture (or will, once it is prepared). */
function hasPicture(c: StoryCard): boolean {
  return c.image !== null && c.imageState !== 'failed';
}

/** Height over width when known; a picture of unknown size counts as square. */
function ratio(c: StoryCard): number {
  const w = c.image?.w ?? 0;
  const h = c.image?.h ?? 0;
  return w > 0 && h > 0 ? h / w : 1;
}

/** Taller than wide: crops badly as a wide lead picture. */
const isPortrait = (c: StoryCard) => ratio(c) > 1;

/**
 * The story that leads a page: a visual story, then one with a landscape (or
 * square) picture, then any picture; a text-only story only when no story on
 * the page has a picture (then there is no lead: see `textCells`).
 */
function pickHero(cards: StoryCard[]): StoryCard | undefined {
  const withPicture = cards.filter(hasPicture);
  return (
    withPicture.find((c) => c.layout === 'visual') ??
    withPicture.find((c) => !isPortrait(c)) ??
    withPicture[0]
  );
}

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
  if (cards.length === 2 && !cards.some(isComic)) {
    const [a, b] = cards as [StoryCard, StoryCard];
    // One picture: it gets the wider column, the text the narrower one.
    if (hasPicture(a) !== hasPicture(b)) {
      const aWide = hasPicture(a);
      put(a, aWide ? span(1, 8) : span(1, 6), FULL_ROWS, aWide ? 'big' : 'col');
      put(
        b,
        aWide ? span(8, 13) : span(6, 13),
        FULL_ROWS,
        aWide ? 'col' : 'big',
      );
      return out;
    }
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
  const picked = pickHero(others);
  if (!picked && !comic) {
    // No pictures at all: equal text cells, two by two, or three columns.
    if (cards.length === 4) {
      cards.forEach((c, j) => {
        const col = j % 2 === 0 ? span(1, 7) : span(7, 13);
        put(c, col, j < 2 ? span(1, 4) : span(4, 7), 'col');
      });
    } else {
      cards.forEach((c, j) => {
        put(c, span(j * 4 + 1, j * 4 + 5), FULL_ROWS, 'col');
      });
    }
    return out;
  }
  const hero = picked ?? others[0]!;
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
  if (pageIndex % 3 === 2 && cards.length === 4 && !isPortrait(hero)) {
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

/** Where a page put its stories, by story id: a layout kept once seen. */
export type FrozenLayouts = Map<
  string,
  { id: string; kind: CellKind; column: string; row: string }[]
>;

/**
 * `spreadCells`, but a page keeps the layout it had when it was first on
 * screen (`onScreen`): a picture that finishes preparing while the reader
 * looks at the page changes the picture, never where the stories sit.
 */
export function placedCells(
  spread: Spread,
  pageIndex: number,
  frozen: FrozenLayouts,
  onScreen: boolean,
): Cell[] {
  const key = spread.cards.map((c) => c.id).join('|');
  const kept = frozen.get(key);
  if (kept) {
    const byId = new Map(spread.cards.map((c) => [c.id, c]));
    return kept.map(({ id, ...at }) => ({ ...at, card: byId.get(id)! }));
  }
  const cells = spreadCells(spread, pageIndex);
  if (onScreen) {
    frozen.set(
      key,
      cells.map((c) => ({
        id: c.card.id,
        kind: c.kind,
        column: c.column,
        row: c.row,
      })),
    );
  }
  return cells;
}
