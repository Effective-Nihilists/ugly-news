// Find a site's feed from whatever address the user pasted: the feed itself, a
// page that links to it, or a page on a site that uses a common feed path.
import { decodeFeedBytes, parseFeed, type ParsedItem } from './parseFeed';
import { safeFetch, type SafeFetchResult } from './safeFetch';

export interface PreviewItem {
  title: string;
  url: string | null;
  publishedAt: number | null;
}

export type DiscoverResult =
  | { feedUrl: string; name: string; siteUrl: string; preview: PreviewItem[] }
  | { error: 'no-feed' | 'unreachable' };

const FETCH = { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 };
const COMMON_PATHS = ['/feed', '/rss', '/feed.xml', '/atom.xml', '/index.xml'];
const PREVIEW_COUNT = 3;
const MAX_NAME_CHARS = 200;
const MAX_SITE_URL_CHARS = 2000;
const MAX_LINK_CANDIDATES = 5;

/** Add https:// when the address has no scheme. Null when it is not a URL. */
export function normalizeAddress(address: string): string | null {
  const s = address.trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = {
  'amp': '&',
  'lt': '<',
  'gt': '>',
  'quot': '"',
  'apos': "'",
  '#39': "'",
};

/** A code point that is safe to show: not a control, surrogate or out of range. */
function safeCodePoint(code: number): boolean {
  return (
    code >= 0x20 &&
    code <= 0x10ffff &&
    !(code >= 0x7f && code <= 0x9f) &&
    !(code >= 0xd800 && code <= 0xdfff)
  );
}

function decodeText(s: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s);
  const raw = cdata ? cdata[1]! : s;
  // One pass, so "&#38;amp;" becomes the literal text "&amp;", not "&".
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
      if (e.startsWith('#')) {
        const code =
          e.slice(0, 2).toLowerCase() === '#x'
            ? parseInt(e.slice(2), 16)
            : parseInt(e.slice(1), 10);
        return safeCodePoint(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// C0/C1 controls and bidi overrides/isolates never belong in a shown name.
function isUnshown(unit: number): boolean {
  return (
    unit < 0x20 ||
    (unit >= 0x7f && unit <= 0x9f) ||
    (unit >= 0x202a && unit <= 0x202e) ||
    (unit >= 0x2066 && unit <= 0x2069)
  );
}

/** A name safe to show other users: cleaned, then cut at `max` code units. */
function cleanName(s: string, max: number): string {
  let kept = '';
  for (let i = 0; i < s.length; i++) {
    if (!isUnshown(s.charCodeAt(i))) kept += s.charAt(i);
  }
  const clean = kept.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  let end = max;
  const last = clean.charCodeAt(end - 1);
  // Do not end on the first half of a surrogate pair.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return clean.slice(0, end);
}

/** The channel title and link: what comes before the first item or entry. */
function feedHead(
  xml: string,
  feedUrl: string,
): { name: string; siteUrl: string } {
  const cut = xml.search(/<(item|entry)[\s>]/i);
  const head = cut === -1 ? xml : xml.slice(0, cut);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  let siteUrl: string | null = null;
  for (const m of head.matchAll(
    /<link\b([^>]*?)(\/?)>(?:([^<]*)<\/link>)?/gi,
  )) {
    const attrs = m[1] ?? '';
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const rel = /rel\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const candidate = href ?? decodeText(m[3] ?? '');
    if (!candidate || (rel && rel !== 'alternate')) continue;
    if (/type\s*=\s*["'][^"']*xml/i.test(attrs)) continue;
    try {
      const u = new URL(candidate, feedUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      siteUrl = u.toString();
      break;
    } catch {
      /* try the next link */
    }
  }
  const origin = new URL(feedUrl);
  return {
    name:
      cleanName((title && decodeText(title)) || '', MAX_NAME_CHARS) ||
      origin.hostname,
    siteUrl:
      siteUrl && siteUrl.length <= MAX_SITE_URL_CHARS
        ? siteUrl
        : origin.origin + '/',
  };
}

function previewOf(items: ParsedItem[]): PreviewItem[] {
  return [...items]
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, PREVIEW_COUNT)
    .map((i) => ({ title: i.title, url: i.url, publishedAt: i.publishedAt }));
}

function asFeed(
  res: SafeFetchResult,
  now: number,
): Extract<DiscoverResult, { feedUrl: string }> | null {
  if (res.status < 200 || res.status >= 300) return null;
  const text = decodeFeedBytes(res.bytes, res.headers.get('content-type'));
  const feedUrl = res.url;
  try {
    const items = parseFeed(text, feedUrl, now);
    return { feedUrl, ...feedHead(text, feedUrl), preview: previewOf(items) };
  } catch {
    return null;
  }
}

function linkedFeeds(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?[^"'>]*alternate/i.test(tag)) continue;
    if (!/type\s*=\s*["']application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href) continue;
    try {
      out.push(new URL(decodeText(href), base).toString());
    } catch {
      /* skip */
    }
  }
  return out;
}

export async function discoverFeed(
  address: string,
  fetcher: typeof safeFetch = safeFetch,
  now: number = Date.now(),
): Promise<DiscoverResult> {
  const start = normalizeAddress(address);
  if (!start) return { error: 'no-feed' };

  let page: SafeFetchResult;
  try {
    page = await fetcher(start, FETCH);
  } catch {
    return { error: 'unreachable' };
  }
  const direct = asFeed(page, now);
  if (direct) return direct;

  const tried = new Set<string>([start, page.url]);
  const candidates: string[] = [];
  if (page.status >= 200 && page.status < 300) {
    const html = decodeFeedBytes(page.bytes, page.headers.get('content-type'));
    candidates.push(...linkedFeeds(html, page.url || start));
  }
  const origin = new URL(page.url || start).origin;
  candidates.splice(MAX_LINK_CANDIDATES);
  for (const p of COMMON_PATHS) candidates.push(origin + p);

  for (const url of candidates) {
    if (tried.has(url)) continue;
    tried.add(url);
    try {
      const found = asFeed(await fetcher(url, FETCH), now);
      if (found) return found;
    } catch {
      /* try the next one */
    }
  }
  return { error: 'no-feed' };
}
