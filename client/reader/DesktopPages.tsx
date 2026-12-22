// The computer's pages: the landing page (the phone's controls, laid out wide)
// and a full-height page of up to four stories placed by `spreadCells`.
import React, { useEffect, useState } from 'react';
import { Pressable } from 'ugly-app/client';
import type { Spread } from '../../shared/reader/layout';
import type { StoryCard } from '../../shared/reader/types';
import {
  BigCount,
  FilterPrompts,
  Filters,
  QuietLink,
  type FilterModel,
} from './Landing';
import { GRID_ROWS, type Cell, type CellKind } from './spreadCells';
import { ageText, pictureMode, whyText } from './storyCard';
import { useShowWhy } from './showWhy';
import { color } from './theme';

export function DesktopLanding({
  model,
  onStart,
}: {
  model: FilterModel;
  onStart: () => void;
}): React.ReactElement {
  return (
    <div
      data-reader-landing=""
      style={{
        height: '100%',
        boxSizing: 'border-box',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
        padding: '44px 64px',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) 520px',
        gap: 64,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          minWidth: 0,
        }}
      >
        <p style={{ margin: 0, fontSize: 26, fontWeight: 800, lineHeight: 1 }}>
          Ugly News
        </p>
        <BigCount model={model} size="desktop" />
      </div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
          gap: 16,
        }}
      >
        <Filters model={model} />
        <FilterPrompts model={model} />
        <Pressable
          as="button"
          data-id="start-reading"
          onPress={onStart}
          style={{
            marginTop: 12,
            minHeight: 62,
            borderRadius: 31,
            border: 0,
            background: color('on'),
            color: color('onInk'),
            font: 'inherit',
            fontSize: 20,
            fontWeight: 800,
            textAlign: 'center',
          }}
        >
          Scroll to start reading
        </Pressable>
        {/* Groups are browsable signed out; settings needs an account. */}
        <div style={{ display: 'flex', gap: 8 }}>
          <QuietLink data-id="landing-open-groups" onPress={model.openGroups}>
            Choose groups and sites
          </QuietLink>
          {model.signedIn && (
            <QuietLink
              data-id="landing-open-settings"
              onPress={model.openSettings}
            >
              Settings
            </QuietLink>
          )}
        </div>
      </div>
    </div>
  );
}

interface KindStyle {
  direction: 'row' | 'column';
  gap: number;
  /** The picture's width beside the text, or 100% above it. */
  pictureWidth: string;
  pictureFlex: string;
  titleSize: number;
  /** Snippet lines with a picture, and without one. */
  lines: [number, number];
  textFlex: string;
}

// The mockup's five cell styles.
const KINDS: Record<CellKind, KindStyle> = {
  big: {
    direction: 'column',
    gap: 14,
    pictureWidth: '100%',
    pictureFlex: '1 1 0',
    titleSize: 34,
    lines: [2, 10],
    textFlex: '0 0 auto',
  },
  side: {
    direction: 'row',
    gap: 18,
    pictureWidth: '42%',
    pictureFlex: 'none',
    titleSize: 22,
    lines: [4, 4],
    textFlex: '1 1 0',
  },
  col: {
    direction: 'column',
    gap: 10,
    pictureWidth: '100%',
    pictureFlex: '1 1 0',
    titleSize: 21,
    lines: [2, 8],
    textFlex: '0 0 auto',
  },
  wide: {
    direction: 'row',
    gap: 34,
    pictureWidth: '58%',
    pictureFlex: 'none',
    titleSize: 46,
    lines: [4, 8],
    textFlex: '1 1 0',
  },
  comic: {
    direction: 'column',
    gap: 10,
    pictureWidth: '100%',
    pictureFlex: '1 1 0',
    titleSize: 24,
    lines: [2, 4],
    textFlex: '0 0 auto',
  },
};

/** The same five styles at phone size. */
const PHONE_KINDS: Record<CellKind, KindStyle> = {
  big: { ...KINDS.big, gap: 10, titleSize: 22, lines: [2, 6] },
  side: {
    ...KINDS.side,
    gap: 12,
    // A phone on its side: the square stays short enough for the page.
    pictureWidth: 'min(34%, 24dvh)',
    titleSize: 17,
    lines: [2, 3],
  },
  col: { ...KINDS.col, gap: 8, titleSize: 20, lines: [2, 6] },
  wide: { ...KINDS.wide, titleSize: 28 },
  comic: { ...KINDS.comic, gap: 8, titleSize: 18, lines: [1, 2] },
};

function clamp(lines: number): React.CSSProperties {
  return {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: lines,
    overflow: 'hidden',
  };
}

function StoryCell({
  card,
  kind,
  column,
  row,
  onOpen,
  phone,
  grow,
  lines,
}: {
  card: StoryCard;
  kind: CellKind;
  column: string;
  row: string;
  onOpen: () => void;
  phone: boolean;
  /**
   * A phone page stacks its stories at their own height; the cell that grows
   * (the lead picture) takes what is left. Undefined on a computer's grid.
   */
  grow?: boolean;
  /** Snippet lines, when the page sets them (`textPageLines`). */
  lines?: number | undefined;
}): React.ReactElement {
  const showWhy = useShowWhy();
  const src = card.image?.src;
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  useEffect(() => {
    setBrokenSrc(null);
  }, [src]);
  const mode = pictureMode(card, src !== undefined && brokenSrc === src);
  const k = (phone ? PHONE_KINDS : KINDS)[kind];
  const comic = card.layout === 'comic';
  const picture: React.CSSProperties = {
    display: 'block',
    minWidth: 0,
    minHeight: 0,
    width: k.pictureWidth,
    flex: k.pictureFlex,
    borderRadius: comic ? 0 : 10,
  };
  const hasPicture = mode !== 'none';
  return (
    <Pressable
      as="button"
      data-id={`open-story-${card.id}`}
      data-read={card.read ? 'true' : 'false'}
      onPress={onOpen}
      style={{
        ...(grow === undefined
          ? { gridColumn: column, gridRow: row, minHeight: 0 }
          : grow
            ? { flex: '1 1 0', minHeight: 180 }
            : comic
              ? { flex: '0 1 auto', minHeight: 0 }
              : { flex: '0 0 auto' }),
        minWidth: 0,
        display: 'flex',
        flexDirection: k.direction,
        gap: k.gap,
        alignItems: 'stretch',
        overflow: 'hidden',
        border: 0,
        padding: 0,
        margin: 0,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'start',
        cursor: 'pointer',
      }}
    >
      {mode === 'picture' && src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => {
            setBrokenSrc(src);
          }}
          style={{
            ...picture,
            // Beside the text, a square: never a sliver as tall as the cell.
            ...(kind === 'side'
              ? { aspectRatio: '1', alignSelf: 'flex-start', flex: 'none' }
              : {}),
            // A comic on a phone page keeps its own shape, shrinking only
            // when the page is short of room.
            ...(comic && grow !== undefined
              ? {
                  aspectRatio: `${card.image?.w ?? 1} / ${card.image?.h ?? 1}`,
                  flex: '0 1 auto',
                  objectPosition: 'left top',
                }
              : {}),
            objectFit: comic ? 'contain' : 'cover',
            objectPosition: comic ? 'left top' : 'center',
          }}
        />
      ) : mode === 'pending' ? (
        <span
          aria-hidden="true"
          style={{
            ...picture,
            ...(kind === 'side'
              ? { aspectRatio: '1', alignSelf: 'flex-start', flex: 'none' }
              : {}),
            background: color('bg'),
          }}
        />
      ) : null}
      <span
        style={{
          // Stacked on a phone page, a column cell is as tall as its text.
          flex:
            grow === false && k.direction === 'column'
              ? '0 0 auto'
              : hasPicture
                ? k.textFlex
                : '1 1 0',
          minWidth: 0,
          minHeight: 0,
          display: 'block',
          overflow: 'hidden',
          order: kind === 'comic' ? -1 : 0,
        }}
      >
        {showWhy && card.why && (
          <span
            data-id={`why-${card.id}`}
            style={{
              display: 'block',
              fontSize: phone ? 12 : 13,
              color: color('muted'),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {whyText(card.why)}
          </span>
        )}
        <span
          style={{
            display: 'block',
            fontSize: phone ? 13 : 15,
            marginBottom: phone ? 2 : 4,
          }}
        >
          <b>{card.siteName}</b>{' '}
          <span style={{ color: color('muted') }}>
            {ageText(card.publishedAt, Date.now())}
            {card.read ? ', read' : ''}
          </span>
          {card.others.length > 0 && (
            <span
              data-id={`sources-${card.id}`}
              style={{
                display: 'inline-block',
                marginLeft: 6,
                padding: '0 7px',
                borderRadius: 9,
                background: color('chip'),
                color: color('text'),
                fontSize: phone ? 12 : 13,
                fontWeight: 700,
                lineHeight: '18px',
                whiteSpace: 'nowrap',
              }}
            >
              +{card.others.length}{' '}
              {card.others.length === 1 ? 'source' : 'sources'}
            </span>
          )}
        </span>
        <span
          style={{
            display: 'block',
            // A hero with no picture leads with a bigger headline.
            fontSize:
              !hasPicture && kind === 'big'
                ? (phone ? PHONE_KINDS : KINDS).wide.titleSize
                : k.titleSize,
            fontWeight: 800,
            lineHeight: 1.1,
            letterSpacing: -0.4,
            overflowWrap: 'anywhere',
          }}
        >
          {card.title}
        </span>
        {card.snippet && (
          <span
            style={{
              ...clamp(lines ?? k.lines[hasPicture ? 0 : 1]),
              marginTop: phone ? 4 : 8,
              fontSize: phone ? 15 : 16,
              color: color('muted'),
            }}
          >
            {card.snippet}
          </span>
        )}
        {/* Room on a large computer cell: the other sites' headlines. */}
        {!phone &&
          (kind === 'big' || kind === 'wide') &&
          card.others.slice(0, 2).map((o) => (
            <span
              key={o.id}
              data-id={`other-headline-${o.id}`}
              style={{
                ...clamp(1),
                marginTop: 8,
                fontSize: 15,
                color: color('muted'),
              }}
            >
              <b style={{ color: color('text') }}>{o.siteName}</b> {o.title}
            </span>
          ))}
      </span>
    </Pressable>
  );
}

/**
 * Snippet lines for a phone page of four text-only stories, so all four fit
 * the screen: six on a tall phone, fewer on a short one or on its side.
 */
export function textPageLines(viewportHeight: number): number {
  return Math.max(1, Math.min(6, Math.floor((viewportHeight - 480) / 55)));
}

/**
 * One full-height page of stories: a computer page, or with `phone` a phone
 * page (one column, smaller type, room for the safe area). `pageIndex` is the
 * spread's, 0-based.
 */
/**
 * The menu button: a round, shadowed disc over the page, so the stories can
 * use the whole screen (owner, 2026-12-15). On a computer it sits on each
 * page; on a phone ReaderPager shows one, fixed over the pager, and the
 * stories scroll under it.
 */
export function PageControls({
  pageId,
  onOpenMenu,
  phone,
}: {
  pageId: string;
  onOpenMenu: () => void;
  phone: boolean;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={`open-menu-${pageId}`}
      aria-label="Open menu"
      onPress={onOpenMenu}
      style={{
        position: 'absolute',
        ...(phone
          ? {
              // Bottom left, in thumb reach (feedback 2026-12-16).
              bottom: 'calc(12px + var(--safe-area-inset-bottom))',
              left: 'calc(12px + var(--safe-area-inset-left))',
            }
          : {
              left: 'calc(16px + var(--safe-area-inset-left, 0px))',
              top: 'calc(20px + var(--safe-area-inset-top, 0px))',
            }),
        width: 44,
        height: 44,
        display: 'grid',
        placeItems: 'center',
        border: 0,
        padding: 0,
        borderRadius: 22,
        background: color('page'),
        color: color('text'),
        boxShadow:
          '0 2px 10px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(0, 0, 0, 0.04)',
      }}
    >
      <svg
        width="18"
        height="14"
        viewBox="0 0 18 14"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M1 1.5h16M1 7h16M1 12.5h16" />
      </svg>
    </Pressable>
  );
}

export function SpreadPage({
  spread,
  cells,
  pageIndex,
  onOpen,
  onOpenMenu,
  phone = false,
}: {
  phone?: boolean;
  spread: Spread;
  /** Where its stories sit (`placedCells`). */
  cells: Cell[];
  pageIndex: number;
  onOpen: (id: string) => void;
  onOpenMenu: () => void;
}): React.ReactElement {
  // Neighbour pages are mounted too: ids carry the page's first story id.
  const pageId = spread.cards[0]?.id ?? String(pageIndex);
  if (phone) {
    // Feedback 2026-12-16 ("page layout has too many gaps"): a phone page no
    // longer splits the screen into fixed rows, which left empty bands under
    // short stories. Each story takes its own height, and a big picture grows
    // into the rest. A comic keeps its shape, and a page with no big picture
    // stacks from the top.
    const growing = cells.filter(
      (c) => c.kind === 'big' && pictureMode(c.card, false) !== 'none',
    );
    const lines =
      cells.length === 4 ? textPageLines(window.innerHeight) : undefined;
    return (
      <div
        data-reader-spread={pageIndex}
        style={{
          height: '100%',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          overflow: 'hidden',
          background: color('page'),
          color: color('text'),
          // The tab bar sits below the page (PhoneTabs); the top runs up to
          // the notch.
          padding:
            'calc(14px + var(--safe-area-inset-top)) calc(16px + var(--safe-area-inset-right)) calc(18px + var(--safe-area-inset-bottom)) calc(16px + var(--safe-area-inset-left))',
        }}
      >
        {cells.map((c) => (
          <StoryCell
            key={c.card.id}
            card={c.card}
            kind={c.kind}
            column={c.column}
            row={c.row}
            phone
            grow={growing.includes(c)}
            lines={lines}
            onOpen={() => {
              onOpen(c.card.id);
            }}
          />
        ))}
      </div>
    );
  }
  const grid = (
    <div
      style={{
        height: '100%',
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
        gridTemplateRows: `repeat(${GRID_ROWS}, minmax(0, 1fr))`,
        gap: '26px 30px',
      }}
    >
      {cells.map((c) => (
        <StoryCell
          key={c.card.id}
          card={c.card}
          kind={c.kind}
          column={c.column}
          row={c.row}
          phone={false}
          onOpen={() => {
            onOpen(c.card.id);
          }}
        />
      ))}
    </div>
  );
  return (
    <div
      data-reader-spread={pageIndex}
      style={{
        position: 'relative',
        height: '100%',
        boxSizing: 'border-box',
        background: color('page'),
        color: color('text'),
        padding:
          'calc(28px + var(--safe-area-inset-top, 0px)) calc(40px + var(--safe-area-inset-right, 0px)) calc(28px + var(--safe-area-inset-bottom, 0px)) calc(76px + var(--safe-area-inset-left, 0px))',
      }}
    >
      {grid}
      <PageControls pageId={pageId} onOpenMenu={onOpenMenu} phone={false} />
    </div>
  );
}
