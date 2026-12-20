// The reader view: one story over the page, opened with `openPopup`. On a
// computer: Back, Previous, Next, See original and Save. On a phone one row:
// Back, then Share, Save and See original (owner, 2026-12-15). Popup
// content is fixed when it opens, so it reads the story from a store the pager
// updates (as the menu does).
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, SimpleScrollView } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import type { Store } from './MenuPopup';
import { PageLoadingBar } from './PageLoading';
import { ReaderView } from './ReaderView';
import { ageText, pictureMode } from './storyCard';
import { SiteName, type SiteAccount } from './SitePopup';
import { usePageRead } from './studioArticle';
import { color } from './theme';
import type { Version } from './versions';

export interface OverlayModel {
  card: StoryCard;
  full: StoryFull | undefined;
  /**
   * The group's versions (the same story from other followed sites), the list
   * card's first. Absent or one long: the story stands alone.
   */
  versions?: Version[];
  /** Show another version in place. */
  showVersion?: (id: string) => void;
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
  /** The phone layout: one row, no Previous and Next. */
  phone: boolean;
  /** See original was pressed (for the ranked feed's taste). */
  onOriginal?: () => void;
  /** "Less like this": learn it, mark the story read, close. */
  lessLikeThis?: () => void;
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

/**
 * The sources of a grouped story, under its byline: one chip per site, the
 * one on screen filled. Wraps rather than scrolls, so no sideways gesture
 * competes with the pages behind (owner, 2026-12-16).
 */
function SourceChips({
  versions,
  shownId,
  onShow,
}: {
  versions: Version[];
  shownId: string;
  onShow: (id: string) => void;
}): React.ReactElement {
  return (
    <div
      data-id="story-sources"
      role="group"
      aria-label={`${versions.length} sources`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        margin: '0 0 18px',
      }}
    >
      {versions.map((v) => {
        const on = v.id === shownId;
        return (
          <Pressable
            key={v.id}
            as="button"
            data-id={`story-source-${v.id}`}
            aria-pressed={on}
            onPress={() => {
              if (!on) onShow(v.id);
            }}
            style={{
              minHeight: 36,
              padding: '0 14px',
              border: 0,
              borderRadius: 18,
              font: 'inherit',
              fontSize: 14,
              fontWeight: 700,
              background: on ? color('on') : color('chip'),
              color: on ? color('onInk') : color('text'),
            }}
          >
            {v.siteName}
          </Pressable>
        );
      })}
    </div>
  );
}

/** After the story: the other sites' versions, each a headline to open. */
function OtherCoverage({
  versions,
  shownId,
  onShow,
}: {
  versions: Version[];
  shownId: string;
  onShow: (id: string) => void;
}): React.ReactElement {
  const rest = versions.filter((v) => v.id !== shownId);
  return (
    <section
      data-id="other-coverage"
      aria-label="Other coverage"
      style={{
        marginTop: 32,
        paddingTop: 20,
        borderTop: `1px solid ${color('line')}`,
      }}
    >
      <h2 style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 800 }}>
        Other coverage
      </h2>
      {rest.map((v) => (
        <Pressable
          key={v.id}
          as="button"
          data-id={`other-coverage-${v.id}`}
          onPress={() => {
            onShow(v.id);
          }}
          style={{
            display: 'block',
            width: '100%',
            padding: '10px 0',
            border: 0,
            background: 'none',
            font: 'inherit',
            color: 'inherit',
            textAlign: 'start',
          }}
        >
          <span style={{ display: 'block', fontSize: 14 }}>
            <b>{v.siteName}</b>{' '}
            <span style={{ color: color('muted') }}>
              {ageText(v.publishedAt, Date.now())}
              {v.read ? ', read' : ''}
            </span>
          </span>
          <span
            style={{
              display: 'block',
              fontSize: 18,
              fontWeight: 800,
              lineHeight: 1.15,
              overflowWrap: 'anywhere',
            }}
          >
            {v.title}
          </span>
          {v.snippet && (
            <span
              style={{
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 2,
                overflow: 'hidden',
                marginTop: 4,
                fontSize: 15,
                color: color('muted'),
              }}
            >
              {v.snippet}
            </span>
          )}
        </Pressable>
      ))}
    </section>
  );
}

/** The usual back control, top left (owner, 2026-12-15). */
function BackButton({
  'data-id': dataId,
  onPress,
}: {
  'data-id': string;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={dataId}
      aria-label="Back"
      onPress={onPress}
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
  );
}

function ComputerBar({ m }: { m: OverlayModel }): React.ReactElement {
  const { card } = m;
  return (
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
      <BackButton data-id="reader-close" onPress={m.close} />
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
        onClick={m.onOriginal}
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
  );
}

function ShareIcon(): React.ReactElement {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
      <path d="M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V12a1.5 1.5 0 0 0-1.5-1.5H16" />
    </svg>
  );
}

function SaveIcon({ saved }: { saved: boolean }): React.ReactElement {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill={saved ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.5 3h11A1.5 1.5 0 0 1 19 4.5V21l-7-4.5L5 21V4.5A1.5 1.5 0 0 1 6.5 3z" />
    </svg>
  );
}

/**
 * The phone's share sheet. Where there is none (Studio on a computer, some
 * browsers) the link is copied instead.
 */
async function shareStory(card: StoryCard): Promise<'shared' | 'copied'> {
  const data = { title: card.title, url: card.url };
  try {
    await native.system.share(data);
    return 'shared';
  } catch (err) {
    // The person closed the sheet: nothing more to do.
    if (err instanceof Error && err.name === 'AbortError') return 'shared';
    await navigator.clipboard.writeText(card.url);
    return 'copied';
  }
}

const iconButton: React.CSSProperties = {
  width: 44,
  height: 44,
  display: 'grid',
  placeItems: 'center',
  border: 0,
  padding: 0,
  background: 'none',
  color: 'inherit',
};

function PhoneBar({ m }: { m: OverlayModel }): React.ReactElement {
  const { card } = m;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => {
      setCopied(false);
    }, 2000);
    return () => {
      clearTimeout(t);
    };
  }, [copied]);
  return (
    <div
      style={{
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        whiteSpace: 'nowrap',
        // At the bottom, within thumb reach (owner, 2026-12-15).
        padding:
          '6px calc(10px + var(--safe-area-inset-right)) calc(6px + var(--safe-area-inset-bottom)) calc(14px + var(--safe-area-inset-left))',
        background: color('bg'),
        color: color('ink'),
        fontWeight: 700,
      }}
    >
      <BackButton data-id="reader-close" onPress={m.close} />
      <div style={{ flex: 1 }} />
      <Pressable
        as="button"
        data-id="reader-share"
        aria-label={copied ? 'Link copied' : 'Share'}
        onPress={() => {
          void shareStory(card).then(
            (how) => {
              if (how === 'copied') setCopied(true);
            },
            (err: unknown) => {
              console.warn('[reader] sharing failed', err);
            },
          );
        }}
        style={iconButton}
      >
        {copied ? (
          <span style={{ fontSize: 14, padding: '0 6px' }}>Copied</span>
        ) : (
          <ShareIcon />
        )}
      </Pressable>
      <Pressable
        as="button"
        data-id="reader-save"
        aria-label={
          m.signedIn ? (card.saved ? 'Saved' : 'Save') : 'Sign in to save'
        }
        aria-pressed={m.signedIn ? card.saved : undefined}
        onPress={m.signedIn ? m.toggleSave : m.signIn}
        style={iconButton}
      >
        <SaveIcon saved={card.saved} />
      </Pressable>
      <a
        href={card.url}
        target="_blank"
        rel="noopener noreferrer"
        data-id="reader-original"
        onClick={m.onOriginal}
        style={{
          minHeight: 44,
          display: 'grid',
          placeItems: 'center',
          padding: '0 4px 0 10px',
          color: 'inherit',
          textUnderlineOffset: 3,
        }}
      >
        See original
      </a>
    </div>
  );
}

export function ReaderOverlay({
  store,
}: {
  store: Store<OverlayModel | null>;
}): React.ReactElement | null {
  const m = useSyncExternalStore(store.subscribe, store.get);
  // The same read ReaderView shows (one per address), for the loading bar.
  const page = usePageRead(m?.full);
  if (!m) return null;
  const { card } = m;
  const versions = m.versions && m.versions.length > 1 ? m.versions : null;
  const showVersion = m.showVersion;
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
      {!m.phone && <ComputerBar m={m} />}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <PageLoadingBar
          key={card.id}
          edge={m.phone ? 'bottom' : 'top'}
          loading={page.state === 'loading'}
          progress={page.state === 'loading' ? page.progress : undefined}
        />
        {/* A new story starts at the top. */}
        <SimpleScrollView key={card.id}>
          <article
            data-story-id={card.id}
            style={{
              maxWidth: 640,
              margin: '0 auto',
              padding: m.phone
                ? 'calc(24px + var(--safe-area-inset-top)) calc(24px + var(--safe-area-inset-right)) 40px calc(24px + var(--safe-area-inset-left))'
                : '36px calc(24px + var(--safe-area-inset-right)) calc(60px + var(--safe-area-inset-bottom)) calc(24px + var(--safe-area-inset-left))',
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
            {versions && showVersion && (
              <SourceChips
                versions={versions}
                shownId={card.id}
                onShow={showVersion}
              />
            )}
            <Picture card={card} />
            <ReaderView
              card={card}
              full={m.full}
              signedIn={m.signedIn}
              onToggleRead={m.toggleRead}
              onSignIn={m.signIn}
              showOriginal={false}
              sidePad={0}
              {...(m.lessLikeThis ? { onLess: m.lessLikeThis } : {})}
              leadShown={pictureMode(card, false) === 'picture'}
            />
            {versions && showVersion && (
              <OtherCoverage
                versions={versions}
                shownId={card.id}
                onShow={showVersion}
              />
            )}
          </article>
        </SimpleScrollView>
      </div>
      {m.phone && <PhoneBar m={m} />}
    </div>
  );
}
