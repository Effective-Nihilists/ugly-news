// One full-screen story on the phone: the reader view itself, laid out to suit
// the story ("Mixed"). Comics show whole, visual stories lead with a large
// picture, news leads with the headline. A picture still being prepared shows
// the headline on the cobalt background until it is ready; a failed or missing
// picture (or one that will not load) gives the text layout.
import React, { useEffect, useState } from 'react';
import { Pressable, SimpleScrollView } from 'ugly-app/client';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import { ReaderView } from './ReaderView';
import { SiteName } from './SitePopup';
import { color } from './theme';

export type PictureMode = 'pending' | 'picture' | 'none';

export function pictureMode(card: StoryCard, broken: boolean): PictureMode {
  if (card.imageState === 'pending') return 'pending';
  if (card.image && card.imageState !== 'failed' && !broken) return 'picture';
  return 'none';
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function ageText(publishedAt: number, now: number): string {
  const min = Math.floor(Math.max(0, now - publishedAt) / 60_000);
  const unit = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? '' : 's'} ago`;
  if (min < 1) return 'just now';
  if (min < 60) return unit(min, 'minute');
  const hours = Math.floor(min / 60);
  if (hours < 24) return unit(hours, 'hour');
  return unit(Math.floor(hours / 24), 'day');
}

const TOP_SPACE = 'calc(66px + var(--safe-area-inset-top))';
const SIDES =
  '0 calc(20px + var(--safe-area-inset-right)) 0 calc(20px + var(--safe-area-inset-left))';

function Headline({
  card,
  onCobalt,
}: {
  card: StoryCard;
  onCobalt?: boolean;
}): React.ReactElement {
  return (
    <div style={{ padding: SIDES }}>
      <p style={{ margin: '0 0 8px', fontSize: 15 }}>
        <SiteName
          storyId={card.id}
          siteId={card.siteId}
          siteName={card.siteName}
        />{' '}
        <span style={{ color: onCobalt ? color('soft') : color('muted') }}>
          {card.author ? `${card.author}, ` : ''}
          {ageText(card.publishedAt, Date.now())}
          {card.read ? ', read' : ''}
        </span>
      </p>
      <h2
        style={{
          margin: '0 0 16px',
          fontSize: card.title.length > 62 ? 29 : 34,
          fontWeight: 800,
          lineHeight: 1.06,
          letterSpacing: -0.6,
          overflowWrap: 'anywhere',
        }}
      >
        {card.title}
      </h2>
    </div>
  );
}

function ChromeButton({
  'data-id': dataId,
  label,
  side,
  onPress,
  children,
}: {
  'data-id': string;
  'label': string;
  'side': 'left' | 'right';
  'onPress': () => void;
  'children': React.ReactNode;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={dataId}
      aria-label={label}
      onPress={onPress}
      style={{
        position: 'absolute',
        top: 'calc(8px + var(--safe-area-inset-top))',
        [side]: `calc(8px + var(--safe-area-inset-${side}))`,
        width: 44,
        height: 44,
        display: 'grid',
        placeItems: 'center',
        border: 0,
        padding: 0,
        background: 'none',
        zIndex: 1,
      }}
    >
      <span
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          background: 'rgba(255,255,255,0.78)',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        {children}
      </span>
    </Pressable>
  );
}

export interface StoryCardViewProps {
  card: StoryCard;
  full: StoryFull | undefined;
  signedIn: boolean;
  onOpenMenu: () => void;
  onToggleSave: () => void;
  onToggleRead: () => void;
  onSignIn: () => void;
}

export function StoryCardView({
  card,
  full,
  signedIn,
  onOpenMenu,
  onToggleSave,
  onToggleRead,
  onSignIn,
}: StoryCardViewProps): React.ReactElement {
  const src = card.image?.src;
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  useEffect(() => {
    setBrokenSrc(null);
  }, [src]);
  const mode = pictureMode(card, src !== undefined && brokenSrc === src);
  const onImgError = () => {
    setBrokenSrc(src ?? null);
  };
  const w = card.image?.w ?? null;
  const h = card.image?.h ?? null;

  const picture = (style: React.CSSProperties, alt: string) =>
    src ? (
      <img
        src={src}
        alt={alt}
        draggable={false}
        onError={onImgError}
        style={{ display: 'block', ...style }}
      />
    ) : null;

  let top: React.ReactNode;
  if (mode === 'pending') {
    top = (
      <div
        style={{
          background: color('bg'),
          color: color('ink'),
          minHeight: 360,
          boxSizing: 'border-box',
          paddingTop: TOP_SPACE,
          paddingBottom: 8,
          marginBottom: 20,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
        }}
      >
        <Headline card={card} onCobalt />
      </div>
    );
  } else if (mode === 'picture' && card.layout === 'visual') {
    top = (
      <>
        {picture(
          {
            width: '100%',
            height: 440,
            objectFit: 'cover',
            marginBottom: 20,
          },
          '',
        )}
        <Headline card={card} />
      </>
    );
  } else if (mode === 'picture' && card.layout === 'comic') {
    top = (
      <>
        <div style={{ height: TOP_SPACE }} />
        <Headline card={card} />
        {picture(
          {
            width: 'calc(100% - 24px)',
            height: 'auto',
            margin: '0 12px 16px',
            ...(w && h ? { aspectRatio: `${w} / ${h}` } : {}),
          },
          `${card.title} comic`,
        )}
      </>
    );
  } else if (mode === 'picture') {
    top = (
      <>
        <div style={{ height: TOP_SPACE }} />
        <Headline card={card} />
        {picture(
          {
            width: '100%',
            height: 220,
            objectFit: 'cover',
            marginBottom: 20,
          },
          '',
        )}
      </>
    );
  } else {
    top = (
      <>
        <div style={{ height: TOP_SPACE }} />
        <Headline card={card} />
      </>
    );
  }

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: color('page'),
        color: color('text'),
        fontFamily: 'var(--reader-sans)',
      }}
    >
      <SimpleScrollView>
        <article
          data-story-id={card.id}
          data-layout={card.layout}
          data-picture={mode}
          style={{
            minHeight: '100%',
            boxSizing: 'border-box',
            paddingBottom: 'calc(34px + var(--safe-area-inset-bottom))',
          }}
        >
          {top}
          <ReaderView
            card={card}
            full={full}
            signedIn={signedIn}
            onToggleRead={onToggleRead}
            onSignIn={onSignIn}
          />
        </article>
      </SimpleScrollView>
      <ChromeButton
        data-id={`open-menu-${card.id}`}
        label="Open menu"
        side="left"
        onPress={onOpenMenu}
      >
        <svg
          width="18"
          height="14"
          viewBox="0 0 18 14"
          stroke="#15121c"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M1 1.5h16M1 7h16M1 12.5h16" />
        </svg>
      </ChromeButton>
      <ChromeButton
        data-id={`save-story-${card.id}`}
        label={
          !signedIn
            ? 'Sign in to save'
            : card.saved
              ? 'Remove from saved'
              : 'Save for later'
        }
        side="right"
        onPress={signedIn ? onToggleSave : onSignIn}
      >
        <svg
          width="16"
          height="18"
          viewBox="0 0 16 18"
          fill={card.saved ? '#15121c' : 'none'}
          stroke="#15121c"
          strokeWidth="1.9"
          aria-hidden="true"
        >
          <path d="M2.5 1.5h11v15L8 12.6l-5.5 3.9z" />
        </svg>
      </ChromeButton>
    </div>
  );
}
