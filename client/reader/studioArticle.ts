// The full story for summary-only feeds, read inside Ugly Studio only (the
// desktop app and the iOS and Android apps). The server never fetches a
// story's page: Cloudflare addresses get 403s and paywalls. Studio loads the
// page in a hidden webview with the user's own browser session
// (`native.browse`), and the article is cut out and cleaned here: Readability,
// then DOMPurify. In a plain browser the reader shows the feed's summary and
// "See original", plus a small Ugly Studio ad on a computer.
import { useCallback, useSyncExternalStore } from 'react';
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

export type PageRead =
  /** Not in Studio, or the feed has the full post: show the feed text. */
  | { state: 'off' }
  /** Reading; `progress` (0..1) where Studio reports it. */
  | { state: 'loading'; progress?: number }
  /** The article: first the early read, then the final one. */
  | { state: 'ready'; html: string }
  | { state: 'failed' };

const OFF: PageRead = { state: 'off' };

/** One read per address, with the components that show it. */
interface PageEntry {
  read: PageRead;
  listeners: Set<() => void>;
}

/** Kept even when a read failed, so it is not repeated. */
const pages = new Map<string, PageEntry>();

function set(e: PageEntry, read: PageRead): void {
  e.read = read;
  for (const l of e.listeners) l();
}

/**
 * Read a story's page in Studio. With a Studio that reports progress
 * (ugly-app 0.1.1144+) the article shows as soon as the page's DOM is parsed,
 * often seconds before the page finishes loading, and the bar follows the
 * real load; the final read then replaces it. Older Studios answer once.
 */
async function readPage(url: string, e: PageEntry): Promise<void> {
  if (!(await allowBrowse())) {
    set(e, { state: 'failed' });
    return;
  }
  try {
    // Readability and DOMPurify load only here, never on phones.
    const { articleFromHtml } = await import('./pageArticle');
    const page = await withTimeout(
      native.browse.extract(url, {
        format: 'html',
        waitMs: SETTLE_MS,
        onProgress: (p) => {
          if (e.read.state !== 'loading') return;
          if (p.stage === 'interactive') {
            const html = articleFromHtml(p.page.content, p.page.url || url);
            if (html) set(e, { state: 'ready', html });
          } else if (p.stage === 'loaded') {
            set(e, { state: 'loading', progress: 1 });
          } else if (p.progress !== undefined) {
            set(e, { state: 'loading', progress: p.progress });
          }
        },
      }),
      READ_TIMEOUT_MS,
    );
    const html = articleFromHtml(page.content, page.url || url);
    // The final read wins; if it found nothing, an early article stays.
    if (html) set(e, { state: 'ready', html });
    else if (e.read.state !== 'ready') set(e, { state: 'failed' });
  } catch (err) {
    console.warn('[reader] reading the page failed', url, err);
    if (e.read.state !== 'ready') set(e, { state: 'failed' });
  }
}

function pageFor(url: string): PageEntry {
  let e = pages.get(url);
  if (!e) {
    e = { read: { state: 'loading' }, listeners: new Set() };
    pages.set(url, e);
    void readPage(url, e);
    while (pages.size > CACHE_MAX) {
      const oldest = pages.keys().next().value;
      if (oldest === undefined) break;
      pages.delete(oldest);
    }
  }
  return e;
}

/** Whether a story's page should be read here. */
function wantsPage(full: StoryFull | undefined): full is StoryFull {
  return full !== undefined && full.previewOnly && inStudio();
}

/** Start reading a story's page ahead of time (the next story). */
export function readAhead(full: StoryFull | undefined): void {
  if (wantsPage(full)) pageFor(full.url);
}

/** The story's page as read in Studio, for the reader view. */
export function usePageRead(full: StoryFull | undefined): PageRead {
  const want = wantsPage(full);
  const url = full?.url;
  // Starting the read here is safe to repeat: one read per address.
  const entry = want && url ? pageFor(url) : null;
  const subscribe = useCallback(
    (cb: () => void) => {
      if (!entry) return () => undefined;
      entry.listeners.add(cb);
      return () => {
        entry.listeners.delete(cb);
      };
    },
    [entry],
  );
  return useSyncExternalStore(subscribe, () => entry?.read ?? OFF);
}
