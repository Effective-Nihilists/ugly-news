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
import { ageText, pictureMode } from './storyCard';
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
    pictureWidth: '34%',
    titleSize: 17,
    lines: [2, 3],
  },
  col: { ...KINDS.col, gap: 8, titleSize: 20, lines: [2, 5] },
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
}: {
  card: StoryCard;
  kind: CellKind;
  column: string;
  row: string;
  onOpen: () => void;
  phone: boolean;
}): React.ReactElement {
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
        gridColumn: column,
        gridRow: row,
        minWidth: 0,
        minHeight: 0,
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
          flex: hasPicture ? k.textFlex : '1 1 0',
          minWidth: 0,
          minHeight: 0,
          display: 'block',
          overflow: 'hidden',
          order: kind === 'comic' ? -1 : 0,
        }}
      >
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
              ...clamp(k.lines[hasPicture ? 0 : 1]),
              marginTop: phone ? 4 : 8,
              fontSize: phone ? 15 : 16,
              color: color('muted'),
            }}
          >
            {card.snippet}
          </span>
        )}
      </span>
    </Pressable>
  );
}

/**
 * One full-height page of stories: a computer page, or with `phone` a phone
 * page (one column, smaller type, room for the safe area). `pageIndex` is the
 * spread's, 0-based.
 */
/**
 * The menu button and "Keep this page unread". On a computer they sit on each
 * page; on a phone ReaderPager shows one set, fixed over the pager, for the
 * page in view.
 */
export function PageControls({
  pageId,
  onOpenMenu,
  keep,
  phone,
}: {
  pageId: string;
  onOpenMenu: () => void;
  keep: { kept: boolean; toggle: () => void } | null;
  phone: boolean;
}): React.ReactElement {
  const menuButton = (
    <Pressable
      as="button"
      data-id={`open-menu-${pageId}`}
      aria-label="Open menu"
      onPress={onOpenMenu}
      style={{
        ...(phone
          ? { marginLeft: -8 }
          : { position: 'absolute', left: 16, top: 20 }),
        width: 44,
        height: 44,
        display: 'grid',
        placeItems: 'center',
        border: 0,
        padding: 0,
        background: 'none',
      }}
    >
      <span
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          // The page colour, a little see-through over a picture, so the
          // disc sits quietly in either theme.
          background: `color-mix(in srgb, ${color('page')} 82%, transparent)`,
          color: color('text'),
          display: 'grid',
          placeItems: 'center',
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
      </span>
    </Pressable>
  );
  const keepButton = keep && (
    <Pressable
      as="button"
      data-id={`keep-page-unread-${pageId}`}
      aria-pressed={keep.kept}
      onPress={keep.toggle}
      style={{
        ...(phone ? {} : { position: 'absolute', right: 40, bottom: 14 }),
        minHeight: phone ? 40 : 44,
        padding: phone ? '0 16px' : '0 18px',
        borderRadius: 22,
        border: 0,
        background: keep.kept ? color('on') : color('bg'),
        color: keep.kept ? color('onInk') : color('ink'),
        font: 'inherit',
        fontSize: phone ? 14 : 15,
        fontWeight: 700,
      }}
    >
      {keep.kept ? 'Kept unread' : 'Keep this page unread'}
    </Pressable>
  );
  return phone ? (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding:
          'calc(8px + var(--safe-area-inset-top)) calc(16px + var(--safe-area-inset-right)) 0 calc(16px + var(--safe-area-inset-left))',
        // Taps between the buttons reach the story underneath.
        pointerEvents: 'none',
      }}
    >
      <div style={{ pointerEvents: 'auto' }}>{menuButton}</div>
      {keepButton && (
        <div style={{ pointerEvents: 'auto', marginLeft: 'auto' }}>
          {keepButton}
        </div>
      )}
    </div>
  ) : (
    <>
      {menuButton}
      {keepButton}
    </>
  );
}

export function SpreadPage({
  spread,
  cells,
  pageIndex,
  onOpen,
  onOpenMenu,
  keep,
  phone = false,
}: {
  phone?: boolean;
  spread: Spread;
  /** Where its stories sit (`placedCells`). */
  cells: Cell[];
  pageIndex: number;
  onOpen: (id: string) => void;
  onOpenMenu: () => void;
  /** "Keep this page unread", shown in the Unread view only. */
  keep: { kept: boolean; toggle: () => void } | null;
}): React.ReactElement {
  // Neighbour pages are mounted too: ids carry the page's first story id.
  const pageId = spread.cards[0]?.id ?? String(pageIndex);
  const grid = (
    <div
      style={{
        height: phone ? undefined : '100%',
        flex: phone ? 1 : undefined,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
        gridTemplateRows: `repeat(${GRID_ROWS}, minmax(0, 1fr))`,
        gap: phone ? '16px 12px' : '26px 30px',
      }}
    >
      {cells.map((c) => (
        <StoryCell
          key={c.card.id}
          card={c.card}
          kind={c.kind}
          column={c.column}
          row={c.row}
          phone={phone}
          onOpen={() => {
            onOpen(c.card.id);
          }}
        />
      ))}
    </div>
  );
  if (phone)
    // On a phone the menu and "Keep this page unread" stay put over the
    // pager (`PageControls` in ReaderPager) and the stories pass under them;
    // the page keeps room at the top for them. (Owner, 2026-12-15.)
    return (
      <div
        data-reader-spread={pageIndex}
        style={{
          height: '100%',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          background: color('page'),
          color: color('text'),
          padding:
            'calc(64px + var(--safe-area-inset-top)) calc(16px + var(--safe-area-inset-right)) calc(20px + var(--safe-area-inset-bottom)) calc(16px + var(--safe-area-inset-left))',
        }}
      >
        {grid}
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
        // Room at the bottom for "Keep this page unread".
        padding: '28px 40px 72px 76px',
      }}
    >
      {grid}
      <PageControls
        pageId={pageId}
        onOpenMenu={onOpenMenu}
        keep={keep}
        phone={false}
      />
    </div>
  );
}
