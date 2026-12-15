// The computer's reader view: one story over the page, opened with
// `openPopup`, with Back, Previous, Next, See original and Save. Popup
// content is fixed when it opens, so it reads the story from a store the pager
// updates (as the menu does).
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, SimpleScrollView } from 'ugly-app/client';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import type { Store } from './MenuPopup';
import { ReaderView } from './ReaderView';
import { ageText, pictureMode } from './storyCard';
import { SiteName, type SiteAccount } from './SitePopup';
import { color } from './theme';

export interface OverlayModel {
  card: StoryCard;
  full: StoryFull | undefined;
  signedIn: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  prev: () => void;
  next: () => void;
  close: () => void;
  toggleSave: () => void;
  toggleRead: () => void;
  signIn: () => void;
  /** For the site popup, which opens from this popup (no app context here). */
  account: SiteAccount;
}

const barButton: React.CSSProperties = {
  minHeight: 44,
  border: 0,
  font: 'inherit',
  fontWeight: 700,
  color: 'inherit',
  background: 'none',
  padding: '0 12px',
};

function Picture({ card }: { card: StoryCard }): React.ReactElement | null {
  const src = card.image?.src;
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  useEffect(() => {
    setBrokenSrc(null);
  }, [src]);
  const mode = pictureMode(card, src !== undefined && brokenSrc === src);
  if (mode !== 'picture' || !src) return null;
  const w = card.image?.w ?? null;
  const h = card.image?.h ?? null;
  return (
    <img
      src={src}
      alt={card.layout === 'comic' ? `${card.title} comic` : ''}
      draggable={false}
      onError={() => {
        setBrokenSrc(src);
      }}
      style={{
        display: 'block',
        width: '100%',
        height: 'auto',
        margin: '0 auto 24px',
        ...(w && h ? { aspectRatio: `${w} / ${h}` } : {}),
      }}
    />
  );
}

export function ReaderOverlay({
  store,
}: {
  store: Store<OverlayModel | null>;
}): React.ReactElement | null {
  const m = useSyncExternalStore(store.subscribe, store.get);
  if (!m) return null;
  const { card } = m;
  return (
    <div
      role="dialog"
      aria-label="Story"
      style={{
        height: '100dvh',
        width: 'min(820px, 100vw)',
        background: color('page'),
        color: color('text'),
        fontFamily: 'var(--reader-sans)',
        fontSize: 16,
        lineHeight: 1.4,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          // A phone (settings' saved stories) puts the rest on a second row.
          flexWrap: 'wrap',
          whiteSpace: 'nowrap',
          // Zero insets on a computer; on a phone (settings' saved stories)
          // the bar clears the notch.
          padding:
            'calc(12px + var(--safe-area-inset-top)) calc(20px + var(--safe-area-inset-right)) 12px calc(20px + var(--safe-area-inset-left))',
          background: color('bg'),
          color: color('ink'),
          fontWeight: 700,
        }}
      >
        {/* The usual back control, top left (owner, 2026-12-15). */}
        <Pressable
          as="button"
          data-id="reader-close"
          aria-label="Back"
          onPress={m.close}
          style={{
            ...barButton,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '0 8px 0 0',
            marginLeft: -6,
          }}
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
          Back
        </Pressable>
        <Pressable
          as="button"
          data-id="reader-prev"
          disabled={!m.hasPrev}
          onPress={m.prev}
          style={{
            ...barButton,
            padding: '0 18px',
            borderRadius: 22,
            background: color('chip'),
          }}
        >
          Previous
        </Pressable>
        <Pressable
          as="button"
          data-id="reader-next"
          disabled={!m.hasNext}
          onPress={m.next}
          style={{
            ...barButton,
            padding: '0 22px',
            borderRadius: 22,
            background: color('on'),
            color: color('onInk'),
          }}
        >
          Next
        </Pressable>
        <a
          href={card.url}
          target="_blank"
          rel="noopener noreferrer"
          data-id="reader-original"
          style={{
            marginLeft: 'auto',
            minHeight: 44,
            display: 'grid',
            placeItems: 'center',
            padding: '0 12px',
            color: 'inherit',
            textUnderlineOffset: 3,
          }}
        >
          See original
        </a>
        <Pressable
          as="button"
          data-id="reader-save"
          aria-label={m.signedIn ? undefined : 'Sign in to save'}
          onPress={m.signedIn ? m.toggleSave : m.signIn}
          style={barButton}
        >
          {card.saved ? 'Saved' : 'Save'}
        </Pressable>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {/* A new story starts at the top. */}
        <SimpleScrollView key={card.id}>
          <article
            data-story-id={card.id}
            style={{
              maxWidth: 640,
              margin: '0 auto',
              padding:
                '36px calc(24px + var(--safe-area-inset-right)) calc(60px + var(--safe-area-inset-bottom)) calc(24px + var(--safe-area-inset-left))',
              boxSizing: 'border-box',
            }}
          >
            <p style={{ margin: '0 0 8px', fontSize: 15 }}>
              <SiteName
                storyId={card.id}
                siteId={card.siteId}
                siteName={card.siteName}
                account={m.account}
              />{' '}
              <span style={{ color: color('muted') }}>
                {card.author ? `${card.author}, ` : ''}
                {ageText(card.publishedAt, Date.now())}
              </span>
            </p>
            <h1
              style={{
                margin: '0 0 22px',
                fontSize: 44,
                fontWeight: 800,
                lineHeight: 1.04,
                letterSpacing: -1,
                overflowWrap: 'anywhere',
              }}
            >
              {card.title}
            </h1>
            <Picture card={card} />
            <ReaderView
              card={card}
              full={m.full}
              signedIn={m.signedIn}
              onToggleRead={m.toggleRead}
              onSignIn={m.signIn}
              showOriginal={false}
              sidePad={0}
            />
          </article>
        </SimpleScrollView>
      </div>
    </div>
  );
}
