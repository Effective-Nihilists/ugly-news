// Where each story of a computer page sits, on a 12-column, 12-row grid, after
// the owner's mockup (Desktop.dc.html). Twelve rows, so a stack of 1, 2, 3 or 4
// stories beside the lead divides evenly. Pure, so it tests without React.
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
/** Rows on a page: `SpreadPage` draws the same grid. */
export const GRID_ROWS = 12;
const FULL_ROWS = span(1, GRID_ROWS + 1);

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
 * the page has a picture (then there is no lead: see `textCells`). A ready
 * picture comes before one still being made.
 */
function pickHero(cards: StoryCard[]): StoryCard | undefined {
  const pick = (cs: StoryCard[]) =>
    cs.find((c) => c.layout === 'visual') ??
    cs.find((c) => !isPortrait(c)) ??
    cs[0];
  const withPicture = cards.filter(hasPicture);
  // A picture still being made may fail and leave the lead's space empty
  // (feedback 2026-12-17, "something just disappeared"): a ready one leads
  // when there is one.
  return (
    pick(withPicture.filter((c) => c.imageState !== 'pending')) ??
    pick(withPicture)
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
    // No pictures at all: equal text cells; two by two, three over two, or
    // three columns.
    if (cards.length === 4) {
      cards.forEach((c, j) => {
        const col = j % 2 === 0 ? span(1, 7) : span(7, 13);
        put(c, col, j < 2 ? span(1, 7) : span(7, 13), 'col');
      });
    } else if (cards.length === 5) {
      cards.forEach((c, j) => {
        if (j < 3) put(c, span(j * 4 + 1, j * 4 + 5), span(1, 7), 'col');
        else put(c, span((j - 3) * 6 + 1, (j - 2) * 6 + 1), span(7, 13), 'col');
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
  // Beside the lead: 1 to 4 stories (five to a page), stacked evenly.
  const h = GRID_ROWS / rest.length;
  const row = (j: number) => span(j * h + 1, (j + 1) * h + 1);

  if (comic) {
    // A wide comic is short: the rest stack under it, the lead beside both.
    if (rest.length === 0) {
      put(comic, span(1, 7), FULL_ROWS, 'comic');
    } else {
      put(comic, span(1, 7), span(1, 7), 'comic');
      const under = 6 / rest.length;
      rest.forEach((c, j) => {
        put(c, span(1, 7), span(7 + j * under, 7 + (j + 1) * under), 'side');
      });
    }
    put(hero, span(7, 13), FULL_ROWS, 'big');
    return out;
  }
  if (pageIndex % 3 === 2 && rest.length >= 3 && !isPortrait(hero)) {
    // The lead across the top, the rest in a row under it.
    const w = 12 / rest.length;
    put(hero, span(1, 13), span(1, 9), 'wide');
    rest.forEach((c, j) => {
      put(c, span(j * w + 1, (j + 1) * w + 1), span(9, 13), 'col');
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

/**
 * A phone page (one to three stories, or four with no pictures), in one column: the lead picture over
 * the rest, which stack under it with a small picture beside the text. With
 * no pictures, the stories share the height evenly.
 */
export function phoneCells(spread: Spread): Cell[] {
  const cards = spread.cards;
  const out: Cell[] = [];
  const all = span(1, 13);
  const put = (card: StoryCard, row: string, kind: CellKind) =>
    out.push({ card, kind, column: all, row });
  const isComic = (c: StoryCard) => c.layout === 'comic';

  if (cards.length === 1) {
    const c = cards[0]!;
    put(c, FULL_ROWS, isComic(c) ? 'comic' : 'big');
    return out;
  }
  const comic = cards.find(isComic);
  const lead = comic ?? pickHero(cards);
  if (!lead) {
    // No pictures: equal text cells, top to bottom.
    const h = GRID_ROWS / cards.length;
    cards.forEach((c, j) => {
      put(c, span(j * h + 1, (j + 1) * h + 1), 'col');
    });
    return out;
  }
  const rest = cards.filter((c) => c !== lead);
  // Two pictures and nothing else: two halves, each picture over its text.
  if (!comic && rest.length === 1 && hasPicture(rest[0]!)) {
    put(lead, span(1, 7), 'big');
    put(rest[0]!, span(7, 13), 'big');
    return out;
  }
  // The lead takes the top 8 rows over one story, or 6 over two; the rest
  // share what is left evenly. A comic shows whole, so it takes the rows its
  // shape needs (on a phone about 360 px wide and 700 px tall, plus its
  // headline), and the story under it gets the rest.
  const leadRows = isComic(lead)
    ? Math.min(8, Math.max(4, Math.ceil(((ratio(lead) * 360 + 80) / 700) * 12)))
    : rest.length === 1
      ? 8
      : 6;
  put(lead, span(1, leadRows + 1), isComic(lead) ? 'comic' : 'big');
  const h = (GRID_ROWS - leadRows) / rest.length;
  rest.forEach((c, j) => {
    put(c, span(leadRows + 1 + j * h, leadRows + 1 + (j + 1) * h), 'side');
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
  /** A phone page: `phoneCells`. */
  phone = false,
): Cell[] {
  const key = spread.cards.map((c) => c.id).join('|');
  const kept = frozen.get(key);
  if (kept) {
    const byId = new Map(spread.cards.map((c) => [c.id, c]));
    return kept.map(({ id, ...at }) => ({ ...at, card: byId.get(id)! }));
  }
  const cells = phone ? phoneCells(spread) : spreadCells(spread, pageIndex);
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
