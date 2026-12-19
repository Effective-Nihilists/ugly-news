// RSS 2.0, RSS 1.0 (rdf:RDF) and Atom into one flat item shape. fast-xml-parser
// is pure JS, so this runs in the Worker. Every item is kept: a comic with only
// a picture, a link post with only a title, a two-line wire story. Nothing here
// judges content; the importer decides what to store.
import { XMLParser } from 'fast-xml-parser';
import { cleanAddress } from '../../shared/reader/address';
import {
  isShareLink,
  isTrackingImage,
  loadFragment,
  plainText,
} from './sanitize';

export interface ParsedItem {
  guid: string;
  url: string | null;
  title: string;
  author: string | null;
  publishedAt: number | null;
  /** The item's own HTML, unsanitised. Pass it through sanitizeHtml before storing. */
  html: string;
  imageUrl: string | null;
}

export class NotAFeedError extends Error {
  constructor(feedUrl: string, detail: string) {
    super(`Not a feed: ${feedUrl} (${detail})`);
    this.name = 'NotAFeedError';
  }
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Keep every value a string: `<guid>12345</guid>` must not become a number.
  parseTagValue: false,
  parseAttributeValue: false,
  // Decodes numeric references (`&#8217;`, `&#038;` in WordPress URLs) and
  // HTML named entities, once, on top of the five XML ones.
  htmlEntities: true,
  isArray: (name) =>
    [
      'item',
      'entry',
      'link',
      'author',
      'dc:creator',
      'media:content',
      'media:thumbnail',
      'media:group',
      'enclosure',
    ].includes(name),
});

// ── narrowing helpers for the parser's untyped output ──────────────────────

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asArray(v: unknown): unknown[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function recs(v: unknown): Rec[] {
  return asArray(v).filter(isRec);
}

/**
 * A node's text whatever shape the parser produced: a bare string, or
 * `{ '#text': … }` when the element carried attributes. An array reads as its
 * first element. Attribute-only nodes read as absent.
 */
function textOf(v: unknown): string | undefined {
  const first = asArray(v)[0];
  if (typeof first === 'string') return first;
  if (typeof first === 'number') return String(first);
  if (isRec(first)) {
    const t = first['#text'];
    if (typeof t === 'string') return t;
    if (typeof t === 'number') return String(t);
  }
  return undefined;
}

function attr(v: unknown, name: string): string | undefined {
  if (!isRec(v)) return undefined;
  const a = v[`@_${name}`];
  return typeof a === 'string' ? a : undefined;
}

function nonEmpty(s: string | undefined): string | undefined {
  const t = s?.trim();
  return t ? t : undefined;
}

// ── field readers ──────────────────────────────────────────────────────────

function httpUrl(raw: string | undefined, base: string): string | null {
  const value = cleanAddress(raw ?? '');
  if (!value) return null;
  try {
    const u = new URL(value, base);
    return u.protocol === 'http:' || u.protocol === 'https:'
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

/** Title text: entity-decoded and tag-free, whether or not the feed escaped HTML. */
function titleOf(item: Rec): string {
  const raw = textOf(item.title) ?? '';
  const text = /[<&]/.test(raw) ? plainText(raw) : raw;
  return text.replace(/\s+/g, ' ').trim();
}

function linkOf(item: Rec, base: string): string | null {
  for (const l of asArray(item.link)) {
    if (typeof l === 'string') {
      const u = httpUrl(l, base);
      if (u) return u;
      continue;
    }
    if (!isRec(l)) continue;
    const href = attr(l, 'href');
    if (href !== undefined) {
      const rel = attr(l, 'rel');
      if (rel === undefined || rel === 'alternate') {
        const u = httpUrl(href, base);
        if (u) return u;
      }
      continue;
    }
    const u = httpUrl(textOf(l), base);
    if (u) return u;
  }
  return null;
}

function rawGuid(item: Rec): string | undefined {
  return nonEmpty(textOf(item.guid)) ?? nonEmpty(textOf(item.id));
}

function isAbsoluteHttp(s: string): boolean {
  return /^https?:\/\/[^/\s]/i.test(s);
}

function authorOf(item: Rec): string | null {
  for (const a of [...asArray(item['dc:creator']), ...asArray(item.author)]) {
    const name = isRec(a) && 'name' in a ? textOf(a.name) : textOf(a);
    const text = nonEmpty(name);
    if (text) return /[<&]/.test(text) ? plainText(text) || null : text;
  }
  return null;
}

function dateOf(item: Rec): string | undefined {
  for (const key of [
    'published',
    'pubDate',
    'dc:date',
    'updated',
    'dc:created',
  ]) {
    const v = nonEmpty(textOf(item[key]));
    if (v) return v;
  }
  return undefined;
}

function publishedAtOf(
  dateStr: string | undefined,
  now: number,
): number | null {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr);
  if (Number.isNaN(ms)) return null;
  return Math.min(ms, now);
}

function htmlOf(item: Rec): string {
  for (const key of ['content:encoded', 'content', 'description', 'summary']) {
    const v = nonEmpty(textOf(item[key]));
    if (v) return v;
  }
  return '';
}

function looksLikeImage(media: Rec): boolean {
  const medium = attr(media, 'medium');
  const type = attr(media, 'type') ?? '';
  if (medium === 'image' || type.startsWith('image/')) return true;
  if (medium !== undefined && medium !== '') return false;
  return /\.(jpe?g|png|gif|webp|avif)(\?|$)/i.test(attr(media, 'url') ?? '');
}

export function usableImage(
  raw: string | undefined,
  base: string,
  width?: string,
  height?: string,
): string | null {
  const url = httpUrl(raw, base);
  if (!url || isTrackingImage(url, width ?? null, height ?? null)) return null;
  return url;
}

function firstInlineImage(html: string, base: string): string | null {
  if (!/<img/i.test(html)) return null;
  const $ = loadFragment(html);
  for (const img of $('img').toArray()) {
    if (isShareLink($(img).closest('a').attr('href'))) continue;
    const a = img.attribs;
    let src = a.src;
    if (src === undefined || src.trim().startsWith('data:')) {
      src = a['data-src'] ?? a['data-lazy-src'] ?? a['data-original'];
    }
    const url = usableImage(src, base, a.width, a.height);
    if (url) return url;
  }
  return null;
}

/** Feed-declared picture first (media:content, media:thumbnail, enclosure), then the first real <img>. */
function imageOf(item: Rec, html: string, base: string): string | null {
  const groups = recs(item['media:group']);
  const contents = [
    ...recs(item['media:content']),
    ...groups.flatMap((g) => recs(g['media:content'])),
  ];
  for (const m of contents) {
    if (!looksLikeImage(m)) continue;
    const url = usableImage(attr(m, 'url'), base);
    if (url) return url;
  }
  const thumbs = [
    ...recs(item['media:thumbnail']),
    ...groups.flatMap((g) => recs(g['media:thumbnail'])),
  ];
  for (const t of thumbs) {
    const url = usableImage(attr(t, 'url'), base);
    if (url) return url;
  }
  for (const e of recs(item.enclosure)) {
    if (!(attr(e, 'type') ?? '').startsWith('image/')) continue;
    const url = usableImage(attr(e, 'url'), base);
    if (url) return url;
  }
  return firstInlineImage(html, base);
}

// ── entry points ───────────────────────────────────────────────────────────

/** An Atom text construct whose markup is inline XHTML rather than escaped. */
const XHTML_TEXT =
  /<((?:[\w-]+:)?(?:title|subtitle|summary|content|rights))(\s[^>]*?\btype\s*=\s*["']xhtml["'][^>]*?)(?<!\/)>([\s\S]*?)<\/\1\s*>/g;

/**
 * Atom `type="xhtml"` puts the markup inline, which the XML parser would turn
 * into child elements and the readers here would see as empty. Wrap it in
 * CDATA first so it arrives as the HTML string it is.
 */
function xhtmlAsText(text: string): string {
  if (!/type\s*=\s*["']xhtml["']/.test(text)) return text;
  return text.replace(
    XHTML_TEXT,
    (_m, tag: string, attrs: string, inner: string) =>
      `<${tag}${attrs}><![CDATA[${inner.trim().replaceAll(']]>', ']]]]><![CDATA[>')}]]></${tag}>`,
  );
}

function itemsOf(doc: Rec, feedUrl: string): Rec[] {
  const rss = doc.rss;
  if (rss !== undefined) {
    const channel = isRec(rss) ? recs(rss.channel)[0] : undefined;
    // Some RSS 0.9x feeds put items beside the channel rather than inside it.
    return [...recs(channel?.item), ...(isRec(rss) ? recs(rss.item) : [])];
  }
  const rdf = doc['rdf:RDF'];
  if (rdf !== undefined) {
    // RSS 1.0: items are siblings of <channel>, not children.
    return isRec(rdf) ? recs(rdf.item) : [];
  }
  const feed = doc.feed;
  if (feed !== undefined) return isRec(feed) ? recs(feed.entry) : [];
  throw new NotAFeedError(feedUrl, 'no rss, rdf:RDF or feed root');
}

/**
 * Parse a feed document into items, in feed order. Relative links and images
 * resolve against `feedUrl`; dates later than `now` are clamped to `now`.
 * Throws NotAFeedError when the text is not RSS or Atom.
 */
export function parseFeed(
  text: string,
  feedUrl: string,
  now: number,
): ParsedItem[] {
  if (!text.trim().startsWith('<')) {
    throw new NotAFeedError(feedUrl, 'does not start with markup');
  }
  let doc: unknown;
  try {
    doc = xml.parse(xhtmlAsText(text));
  } catch (error) {
    throw new NotAFeedError(
      feedUrl,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!isRec(doc)) throw new NotAFeedError(feedUrl, 'empty document');

  return itemsOf(doc, feedUrl).map((item) => {
    const title = titleOf(item);
    const dateStr = dateOf(item);
    const guidText = rawGuid(item);
    let url = linkOf(item, feedUrl);
    if (!url && guidText && isAbsoluteHttp(guidText)) {
      url = httpUrl(guidText, feedUrl);
    }
    const html = htmlOf(item);
    return {
      guid: guidText ?? url ?? `${title}|${dateStr ?? ''}`,
      url,
      title,
      author: authorOf(item),
      publishedAt: publishedAtOf(dateStr, now),
      html,
      imageUrl: imageOf(item, html, feedUrl),
    };
  });
}

// ── bytes to text ──────────────────────────────────────────────────────────

/** windows-1252 code points for bytes 0x80–0x9f (the rest of Latin-1 is identity). */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030,
  0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d,
  0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e,
  0x178,
];

const LATIN1_LABELS = new Set([
  'iso-8859-1',
  'iso8859-1',
  'latin1',
  'l1',
  'windows-1252',
  'cp1252',
  'us-ascii',
  'ascii',
]);

function decodeCp1252(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    const chunk = Array.from(bytes.subarray(i, i + 8192), (b) =>
      b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80]! : b,
    );
    out += String.fromCharCode(...chunk);
  }
  return out;
}

function charsetOf(contentType: string | null): string | undefined {
  const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? '');
  return m?.[1]?.toLowerCase();
}

/**
 * Decode a fetched feed body: a BOM wins, then the Content-Type charset, then
 * the XML declaration's encoding, then UTF-8. Latin-1 is decoded by hand when
 * the runtime's TextDecoder does not know the label.
 */
export function decodeFeedBytes(
  bytes: Uint8Array,
  contentType: string | null,
): string {
  let label: string | undefined;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    label = 'utf-8';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be';
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le';
  label ??= charsetOf(contentType);
  if (!label) {
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    label = /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i
      .exec(head)?.[1]
      ?.toLowerCase();
  }
  label ??= 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    if (LATIN1_LABELS.has(label)) return decodeCp1252(bytes);
    return new TextDecoder('utf-8').decode(bytes);
  }
}
