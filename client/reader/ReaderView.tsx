// The reader view's text and footer, inside a full-screen story page. Shows the
// feed text at once. For a summary-only feed, Ugly Studio reads the story's
// page (studioArticle.ts) and swaps the article in; anywhere else a small ad
// says Studio would. The feed HTML is sanitised by the server, the page by
// DOMPurify; here links open in a new tab and pictures that fail to load are
// hidden, so no broken image ever shows.
import React, { useEffect, useMemo, useRef } from 'react';
import { Pressable } from 'ugly-app/client';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import {
  onPhone,
  STUDIO_URL,
  usePageRead,
  type PageRead,
} from './studioArticle';
import { isLeadPicture } from '../../shared/reader/leadPicture';
import { PageLoadingNote } from './PageLoading';
import { color } from './theme';

/**
 * Links to a new tab, safely; pictures load lazily. A picture that repeats the
 * lead drawn above the text (any of `leads`) is dropped, with a wrapper it
 * leaves empty.
 */
export function prepareStoryHtml(
  html: string,
  leads: readonly (string | null | undefined)[] = [],
): string {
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
  // Publishers sometimes ship two sizes of an inline image back to back.
  // Keep legitimate repeats separated by article text.
  let previous: HTMLImageElement | undefined;
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src');
    if (isLeadPicture(src, leads)) {
      dropPicture(img, root);
      continue;
    }
    if (previous && isLeadPicture(src, [previous.getAttribute('src')])) {
      const gap = doc.createRange();
      gap.setStartAfter(previous);
      gap.setEndBefore(img);
      if (
        !gap.toString().trim() &&
        !gap.cloneContents().querySelector('video, iframe, svg')
      ) {
        dropPicture(img, root);
        continue;
      }
    }
    previous = img;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  }
  return root.innerHTML;
}

/** Remove `img`, then each wrapper (p, figure, a, picture...) it leaves empty. */
function dropPicture(img: Element, root: Element): void {
  let el: Element | null = img;
  while (el && el !== root) {
    const parent: Element | null = el.parentElement;
    el.remove();
    if (
      !parent ||
      parent === root ||
      parent.textContent?.trim() ||
      parent.querySelector('img, video, iframe, svg')
    )
      break;
    el = parent;
  }
}

function hideBroken(img: HTMLImageElement): void {
  img.style.display = 'none';
}

function StoryHtml({
  html,
  leads,
}: {
  html: string;
  leads: readonly (string | null | undefined)[];
}): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [lead0, lead1] = leads;
  const prepared = useMemo(
    () => prepareStoryHtml(html, [lead0, lead1]),
    [html, lead0, lead1],
  );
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
  leadShown = false,
  onLess,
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
  /** The lead picture is drawn above, so the text should not repeat it. */
  leadShown?: boolean;
  /** "Less like this" (signed in, ranked feed). */
  onLess?: () => void;
}): React.ReactElement {
  const sides = `calc(${sidePad}px + var(--safe-area-inset-right)) 0 calc(${sidePad}px + var(--safe-area-inset-left))`;
  const page = usePageRead(full);
  const leads = leadShown ? [card.image?.src, full?.leadSrc] : [];
  return (
    <>
      <div
        data-reader-text={
          page.state === 'ready' ? 'page' : full ? 'feed' : 'snippet'
        }
        style={{
          padding: `0 ${sides}`,
          fontFamily: 'var(--reader-serif)',
          fontSize: 18,
          lineHeight: 1.58,
        }}
      >
        {page.state === 'ready' ? (
          <StoryHtml html={page.html} leads={leads} />
        ) : full ? (
          <StoryHtml html={full.html} leads={leads} />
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
        {full?.previewOnly && <PreviewNote page={page} storyId={card.id} />}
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
          <>
            <Pressable
              as="button"
              data-id={`toggle-read-${card.id}`}
              onPress={onToggleRead}
              style={footerButton}
            >
              {card.read ? 'Mark unread' : 'Mark read'}
            </Pressable>
            {onLess && (
              <Pressable
                as="button"
                data-id={`less-like-this-${card.id}`}
                onPress={onLess}
                style={footerButton}
              >
                Less like this
              </Pressable>
            )}
          </>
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

/**
 * Under a summary: in Studio, how reading the page went; in a computer's
 * browser a small ad for Studio, which can show the whole story here; in a
 * phone's browser just the note (Studio's phone apps are not in the stores).
 */
function PreviewNote({
  page,
  storyId,
}: {
  page: PageRead;
  storyId: string;
}): React.ReactElement | null {
  const muted: React.CSSProperties = {
    margin: '0 0 4px',
    color: color('muted'),
    fontSize: 15,
  };
  if (page.state === 'ready') return null;
  if (page.state === 'loading')
    return (
      <PageLoadingNote
        storyId={storyId}
        style={muted}
        progress={page.progress}
      />
    );
  if (page.state === 'failed')
    return (
      <p data-id={`page-failed-${storyId}`} style={muted}>
        The full story could not be opened here.
      </p>
    );
  if (onPhone())
    return (
      <p data-id={`preview-only-${storyId}`} style={muted}>
        This site only shares a preview.
      </p>
    );
  return (
    <p data-id={`studio-ad-${storyId}`} style={muted}>
      This site only shares a preview.{' '}
      <a
        href={STUDIO_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-id={`get-studio-${storyId}`}
        style={{ color: color('text'), fontWeight: 700 }}
      >
        Ugly Studio
      </a>{' '}
      shows the whole story right here.
    </p>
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
