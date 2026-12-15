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
import { ageText, pictureMode } from './StoryCardView';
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
}: {
  card: StoryCard;
  kind: CellKind;
  column: string;
  row: string;
  onOpen: () => void;
}): React.ReactElement {
  const src = card.image?.src;
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  useEffect(() => {
    setBrokenSrc(null);
  }, [src]);
  const mode = pictureMode(card, src !== undefined && brokenSrc === src);
  const k = KINDS[kind];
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
            objectFit: comic ? 'contain' : 'cover',
            objectPosition: comic ? 'left top' : 'center',
          }}
        />
      ) : mode === 'pending' ? (
        <span
          aria-hidden="true"
          style={{ ...picture, background: color('bg') }}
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
        <span style={{ display: 'block', fontSize: 15, marginBottom: 4 }}>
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
                ? KINDS.wide.titleSize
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
              marginTop: 8,
              fontSize: 16,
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

/** One full-height computer page. `pageIndex` is the spread's, 0-based. */
export function SpreadPage({
  spread,
  cells,
  pageIndex,
  onOpen,
  onOpenMenu,
  keep,
}: {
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
      <div
        style={{
          height: '100%',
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
            onOpen={() => {
              onOpen(c.card.id);
            }}
          />
        ))}
      </div>
      <Pressable
        as="button"
        data-id={`open-menu-${pageId}`}
        aria-label="Open menu"
        onPress={onOpenMenu}
        style={{
          position: 'absolute',
          left: 16,
          top: 20,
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
      {keep && (
        <Pressable
          as="button"
          data-id={`keep-page-unread-${pageId}`}
          aria-pressed={keep.kept}
          onPress={keep.toggle}
          style={{
            position: 'absolute',
            right: 40,
            bottom: 14,
            minHeight: 44,
            padding: '0 18px',
            borderRadius: 22,
            border: 0,
            background: keep.kept ? color('on') : color('bg'),
            color: keep.kept ? color('onInk') : color('ink'),
            font: 'inherit',
            fontSize: 15,
            fontWeight: 700,
          }}
        >
          {keep.kept ? 'Kept unread' : 'Keep this page unread'}
        </Pressable>
      )}
    </div>
  );
}
