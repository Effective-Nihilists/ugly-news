// The full story for summary-only feeds, read inside Ugly Studio only (the
// desktop app and the iOS and Android apps). The server never fetches a
// story's page: Cloudflare addresses get 403s and paywalls. Studio loads the
// page in a hidden webview with the user's own browser session
// (`native.browse`), and the article is cut out and cleaned here: Readability,
// then DOMPurify. In a plain browser the reader shows the feed's summary and
// "See original", plus a small Ugly Studio ad on a computer.
import { useEffect, useState } from 'react';
import { native, nativePlatform, permissions } from 'ugly-app/native';
import type { StoryFull } from '../../shared/reader/types';

/** Studio's own navigation cap is 30 s; give up a little sooner. */
const READ_TIMEOUT_MS = 25_000;
/** Let late scripts fill the page in before it is read. */
const SETTLE_MS = 600;
/** Pages kept in memory: the open story, the next, and a few behind. */
const CACHE_MAX = 30;

export const STUDIO_URL = 'https://studio.ugly.bot';

/**
 * True inside any Ugly Studio shell, the only places a story's page is read.
 * Desktop and both phone apps implement `browse` (ugly-app 0.1.1143+ keeps it
 * on the phone instead of sending it to a paired desktop).
 */
export function inStudio(): boolean {
  try {
    return nativePlatform() !== 'web';
  } catch {
    return false;
  }
}

/**
 * A phone or tablet browser. Studio's phone apps are not in the stores, so
 * there the reader offers no Studio ad, only the original.
 */
export function onPhone(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS reports a Mac; a Mac has no touch points.
  const iPad = ua.includes('Macintosh') && navigator.maxTouchPoints > 1;
  return iPad || /Android|iPhone|iPad|iPod|Mobile/.test(ua);
}

let browseAllowed: Promise<boolean> | null = null;

/**
 * Studio pre-grants `browse` to news.ugly.bot. An older Studio (or local dev)
 * asks the user once; a refusal is remembered until the page reloads.
 */
function allowBrowse(): Promise<boolean> {
  browseAllowed ??= permissions
    .ensure('browse')
    .then(() => true)
    .catch(async () => {
      const granted = await permissions.request({ browse: true });
      const state = granted.browse;
      return state !== undefined && state !== 'denied' && state !== 'prompt';
    })
    .catch((err: unknown) => {
      console.warn('[reader] Studio would not read pages', err);
      return false;
    });
  return browseAllowed;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`no answer in ${ms} ms`));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

async function readPage(url: string): Promise<string | null> {
  if (!(await allowBrowse())) return null;
  try {
    const page = await withTimeout(
      native.browse.extract(url, { format: 'html', waitMs: SETTLE_MS }),
      READ_TIMEOUT_MS,
    );
    // Readability and DOMPurify load only here, never on phones.
    const { articleFromHtml } = await import('./pageArticle');
    return articleFromHtml(page.content, page.url || url);
  } catch (err) {
    console.warn('[reader] reading the page failed', url, err);
    return null;
  }
}

/** One read per address; a failed read is kept too, so it is not repeated. */
const pages = new Map<string, Promise<string | null>>();

function pageFor(url: string): Promise<string | null> {
  let p = pages.get(url);
  if (!p) {
    p = readPage(url);
    pages.set(url, p);
    while (pages.size > CACHE_MAX) {
      const oldest = pages.keys().next().value;
      if (oldest === undefined) break;
      pages.delete(oldest);
    }
  }
  return p;
}

/** Whether a story's page should be read here. */
function wantsPage(full: StoryFull | undefined): full is StoryFull {
  return full !== undefined && full.previewOnly && inStudio();
}

/** Start reading a story's page ahead of time (the next story). */
export function readAhead(full: StoryFull | undefined): void {
  if (wantsPage(full)) void pageFor(full.url);
}

export type PageRead =
  /** Not in Studio, or the feed has the full post: show the feed text. */
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'ready'; html: string }
  | { state: 'failed' };

/** The story's page as read in Studio, for the reader view. */
export function usePageRead(full: StoryFull | undefined): PageRead {
  const want = wantsPage(full);
  const url = full?.url;
  const [read, setRead] = useState<{ url: string; html: string | null }>();
  useEffect(() => {
    if (!want || !url) return;
    let live = true;
    void pageFor(url).then((html) => {
      if (live) setRead({ url, html });
    });
    return () => {
      live = false;
    };
  }, [want, url]);
  if (!want || !url) return { state: 'off' };
  if (read?.url !== url) return { state: 'loading' };
  return read.html === null
    ? { state: 'failed' }
    : { state: 'ready', html: read.html };
}
