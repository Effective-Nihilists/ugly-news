// Fetches a story's own page and cleans it to the article, for feeds that
// share only a summary. No readability library: JSON-LD `articleBody` when the
// publisher gives a full one, otherwise the first likely article container with
// the page furniture taken out, then the shared allowlist sanitiser.
import { z } from 'zod';
import { safeFetch } from './safeFetch';
import { loadFragment, sanitizeHtml, wordCount } from './sanitize';

/** Under this many words the page is a teaser, a paywall or a cookie wall. */
export const ARTICLE_MIN_WORDS = 150;
const ARTICLE_TIMEOUT_MS = 10_000;
const ARTICLE_MAX_BYTES = 3 * 1024 * 1024;
/**
 * Cleaned articles longer than this are not stored; the story shows its
 * preview. With the 200,000-character feed text cap, a story row then stays
 * under about 1.6 MB even at 3 UTF-8 bytes a character, inside D1's 2 MB.
 */
export const ARTICLE_MAX_HTML_CHARS = 300_000;

/** Likely article containers, most specific first. */
const CONTAINERS = [
  'article',
  '[itemprop=articleBody]',
  '[role=article]',
  '.article-content',
  '.entry-content',
  '.post-content',
  'main',
];

/** Page furniture removed from inside the chosen container. */
const FURNITURE = [
  'script',
  'style',
  'noscript',
  'nav',
  'header',
  'footer',
  'aside',
  'form',
  'iframe',
  '.ad',
  '.ads',
  '.advert',
  '.advertisement',
  '[class*=share]',
  '.social',
  '.social-share',
  '.related',
  '.newsletter',
  '.comments',
  '#comments',
  '[id^=comments]',
  '.sidebar',
  '.menu',
  '.navigation',
].join(',');

const LdNodeSchema = z.object({
  'articleBody': z.string().optional(),
  '@graph': z.array(z.unknown()).optional(),
});

/** Every articleBody in a JSON-LD value (an object, an array or an @graph). */
function articleBodies(value: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  const list = z.array(z.unknown()).safeParse(value);
  if (list.success)
    return list.data.flatMap((v) => articleBodies(v, depth + 1));
  const node = LdNodeSchema.safeParse(value);
  if (!node.success) return [];
  const out = node.data.articleBody ? [node.data.articleBody] : [];
  for (const v of node.data['@graph'] ?? [])
    out.push(...articleBodies(v, depth + 1));
  return out;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** articleBody is plain text: blank lines (or single ones) separate paragraphs. */
function textToHtml(text: string): string {
  return text
    .split(/\n\s*\n|\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('\n');
}

function fromJsonLd(html: string): string | null {
  const $ = loadFragment(html);
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    let json: unknown;
    try {
      json = JSON.parse($(el).text());
    } catch {
      continue;
    }
    for (const body of articleBodies(json)) {
      const out = textToHtml(body);
      if (wordCount(out) >= ARTICLE_MIN_WORDS) return out;
    }
  }
  return null;
}

function fromContainer(html: string): string | null {
  const $ = loadFragment(html);
  for (const selector of CONTAINERS) {
    const el = $(selector).first();
    if (el.length === 0) continue;
    el.find(FURNITURE).remove();
    const inner = el.html();
    if (inner && wordCount(inner) >= ARTICLE_MIN_WORDS) return inner;
  }
  return null;
}

function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/**
 * The cleaned article at `url`, or null when the page is blocked, is not HTML,
 * has fewer than 150 words once cleaned, or is too long to store.
 */
export async function fetchArticle(
  url: string,
  fetcher: typeof safeFetch = safeFetch,
): Promise<{ html: string } | null> {
  let res: Awaited<ReturnType<typeof safeFetch>>;
  try {
    res = await fetcher(url, {
      timeoutMs: ARTICLE_TIMEOUT_MS,
      maxBytes: ARTICLE_MAX_BYTES,
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
  } catch (e) {
    console.warn(
      `[reader/article] ${url}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
  if (res.status < 200 || res.status >= 300) return null;
  const type = res.headers.get('content-type') ?? '';
  if (type && !/html/i.test(type)) return null;
  const page = decode(res.bytes, type);

  const raw = fromJsonLd(page) ?? fromContainer(page);
  if (!raw) return null;
  const html = sanitizeHtml(raw, res.url);
  if (wordCount(html) < ARTICLE_MIN_WORDS) return null;
  if (html.length > ARTICLE_MAX_HTML_CHARS) {
    console.warn(
      `[reader/article] ${url}: ${html.length} characters once cleaned, over ${ARTICLE_MAX_HTML_CHARS}; showing the preview`,
    );
    return null;
  }
  return { html };
}
