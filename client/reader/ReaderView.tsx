// The reader view's text and footer, inside a full-screen story page. Shows the
// feed text at once and the full story once `readerStory` answers. The HTML is
// already sanitised by the server; here links open in a new tab and pictures
// that fail to load are hidden, so no broken image ever shows.
import React, { useEffect, useMemo, useRef } from 'react';
import { Pressable } from 'ugly-app/client';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import { color } from './theme';

/** Links to a new tab, safely; pictures load lazily. */
export function prepareStoryHtml(html: string): string {
  const doc = new DOMParser().parseFromString(
    `<div>${html}</div>`,
    'text/html',
  );
  const root = doc.body.firstElementChild;
  if (!root) return '';
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  }
  for (const img of Array.from(root.querySelectorAll('img'))) {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  }
  return root.innerHTML;
}

function hideBroken(img: HTMLImageElement): void {
  img.style.display = 'none';
}

function StoryHtml({ html }: { html: string }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const prepared = useMemo(() => prepareStoryHtml(html), [html]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Load errors do not bubble, but they do pass the capture phase.
    const onError = (e: Event) => {
      if (e.target instanceof HTMLImageElement) hideBroken(e.target);
    };
    el.addEventListener('error', onError, true);
    for (const img of Array.from(el.querySelectorAll('img'))) {
      if (img.complete && img.naturalWidth === 0 && img.src) hideBroken(img);
    }
    return () => {
      el.removeEventListener('error', onError, true);
    };
  }, [prepared]);
  return (
    <div
      ref={ref}
      className="reader-body"
      dangerouslySetInnerHTML={{ __html: prepared }}
    />
  );
}

export function ReaderView({
  card,
  full,
  signedIn,
  onToggleRead,
  onSignIn,
  showOriginal = true,
  sidePad = 20,
}: {
  card: StoryCard;
  full: StoryFull | undefined;
  signedIn: boolean;
  onToggleRead: () => void;
  onSignIn: () => void;
  /** False where a toolbar already has "See original" (the computer overlay). */
  showOriginal?: boolean;
  /** Space at the sides, in px, inside the safe area. */
  sidePad?: number;
}): React.ReactElement {
  const sides = `calc(${sidePad}px + var(--safe-area-inset-right)) 0 calc(${sidePad}px + var(--safe-area-inset-left))`;
  return (
    <>
      <div
        data-reader-text={full ? full.source : 'snippet'}
        style={{
          padding: `0 ${sides}`,
          fontFamily: 'var(--reader-serif)',
          fontSize: 18,
          lineHeight: 1.58,
        }}
      >
        {full ? (
          <StoryHtml html={full.html} />
        ) : card.snippet ? (
          <div className="reader-body">
            <p>{card.snippet}</p>
          </div>
        ) : null}
      </div>
      <div
        style={{
          padding: `4px ${sides}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {full?.previewOnly && (
          <p style={{ margin: '0 0 4px', color: color('muted') }}>
            This site only shares a preview.
          </p>
        )}
        {showOriginal && (
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            data-id={`see-original-${card.id}`}
            draggable={false}
            style={{
              minHeight: 52,
              borderRadius: 26,
              background: color('tint'),
              color: color('text'),
              fontWeight: 700,
              display: 'grid',
              placeItems: 'center',
              textDecoration: 'none',
            }}
          >
            See original
          </a>
        )}
        {signedIn ? (
          <Pressable
            as="button"
            data-id={`toggle-read-${card.id}`}
            onPress={onToggleRead}
            style={footerButton}
          >
            {card.read ? 'Mark unread' : 'Mark read'}
          </Pressable>
        ) : (
          <Pressable
            as="button"
            data-id={`story-sign-in-${card.id}`}
            onPress={onSignIn}
            style={footerButton}
          >
            Sign in to keep read marks and save stories
          </Pressable>
        )}
      </div>
    </>
  );
}

const footerButton: React.CSSProperties = {
  minHeight: 44,
  border: 0,
  background: 'none',
  font: 'inherit',
  fontSize: 15,
  textAlign: 'center',
  color: color('muted'),
};
