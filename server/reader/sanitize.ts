// Feed and article HTML is third-party markup shown inside our pages. Every
// element and attribute goes through an allowlist; anything executable,
// embedded or styled is dropped. cheerio/slim (htmlparser2 only) keeps this
// free of Node-only code so it runs in the Worker.
import { load } from 'cheerio/slim';
import type { CheerioAPI } from 'cheerio/slim';
import { cleanAddress } from '../../shared/reader/address';

/** Elements removed together with everything inside them. */
const DROP = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'select',
  'option',
  'textarea',
  'svg',
  'math',
  'template',
  'noscript',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'dialog',
]);

/** Elements kept (with only the attributes allowed below). Others are unwrapped. */
const KEEP = new Set([
  'p',
  'br',
  'hr',
  'a',
  'img',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'blockquote',
  'q',
  'cite',
  'pre',
  'code',
  'kbd',
  'samp',
  'em',
  'strong',
  'b',
  'i',
  'u',
  's',
  'del',
  'ins',
  'mark',
  'small',
  'sub',
  'sup',
  'abbr',
  'time',
  'figure',
  'figcaption',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
]);

/** Layout blocks kept as attribute-less <div>s. */
const BLOCK_CONTAINERS = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'aside',
  'main',
  'center',
  'details',
  'summary',
]);

/** Block-level elements that separate words when the markup becomes text. */
const BLOCKS =
  'p,br,hr,div,section,article,header,footer,aside,li,dt,dd,h1,h2,h3,h4,h5,h6,blockquote,pre,figure,figcaption,table,tr,td,th,caption';

/** Lazy-loading attributes that carry the real picture when `src` is a placeholder. */
const LAZY_SRC = ['data-src', 'data-lazy-src', 'data-original'];

/**
 * htmlparser2 in HTML mode, writing characters as UTF-8 rather than numeric
 * references (`—` not `&#x2014;`); only `&`, `<`, `>` and quotes are escaped.
 */
const LOAD_OPTIONS = {
  xml: {
    xmlMode: false,
    decodeEntities: true,
    encodeEntities: 'utf8' as const,
  },
};

/** Parse an HTML fragment with the options every reader module uses. */
export function loadFragment(html: string): CheerioAPI {
  return load(html, LOAD_OPTIONS, false);
}

/** Share buttons that feeds append to every item (Slashdot, WordPress plugins). */
const SHARE_LINK =
  /^https?:\/\/(www\.)?(twitter\.com\/(home\?status|intent\/|share)|x\.com\/(intent\/|share)|facebook\.com\/sharer|linkedin\.com\/share|reddit\.com\/submit|pinterest\.com\/pin\/create)/i;

/** True for a link that is a social share button rather than content. */
export function isShareLink(href: string | undefined): boolean {
  return href !== undefined && SHARE_LINK.test(href.trim());
}

const TRACKER_URL =
  /feedburner\.com\/~(r|ff)\/|feeds\.feedblitz\.com|\/pixel(\.gif|\.png|\?|$)|tracking|spacer\.gif|transparent\.gif|1x1\./i;

/** True for a URL or size that marks an image as a tracking pixel, not art. */
export function isTrackingImage(
  src: string,
  width?: string | null,
  height?: string | null,
): boolean {
  const tiny = (v: string | null | undefined) =>
    v !== undefined && v !== null && /^\s*[01](px)?\s*$/.test(v);
  return TRACKER_URL.test(src) || tiny(width) || tiny(height);
}

function resolve(raw: string, baseUrl: string): URL | null {
  const value = cleanAddress(raw);
  if (!value) return null;
  try {
    return new URL(value, baseUrl);
  } catch {
    return null;
  }
}

function safeHref(raw: string | undefined, baseUrl: string): string | null {
  if (raw === undefined) return null;
  const u = resolve(raw, baseUrl);
  if (!u) return null;
  return u.protocol === 'http:' ||
    u.protocol === 'https:' ||
    u.protocol === 'mailto:'
    ? u.toString()
    : null;
}

function safeSrc(raw: string | undefined, baseUrl: string): string | null {
  if (raw === undefined) return null;
  const u = resolve(raw, baseUrl);
  if (!u) return null;
  return u.protocol === 'http:' || u.protocol === 'https:'
    ? u.toString()
    : null;
}

function removeComments($: CheerioAPI): void {
  $.root()
    .find('*')
    .addBack()
    .contents()
    .filter((_, n) => {
      const type: string = n.type;
      return type === 'comment' || type === 'directive';
    })
    .remove();
}

function removeFeedJunk($: CheerioAPI): void {
  $('.feedflare').remove();
  $('a')
    .filter((_, el) => isShareLink(el.attribs.href))
    .remove();
  $('a')
    .filter((_, el) => $(el).text().trim() === 'Read the rest')
    .remove();
}

function cleanAttrs(
  attribs: Record<string, string>,
  names: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = attribs[n];
    if (v !== undefined) out[n] = v;
  }
  return out;
}

/**
 * Sanitise third-party HTML against an allowlist. Links keep http(s)/mailto
 * only and open in a new tab; images keep http(s) `src` only and load lazily
 * without a referrer. `srcset` is stripped (not resolved): one resolved `src`
 * is enough for a reader view and avoids validating every candidate.
 */
export function sanitizeHtml(html: string, baseUrl: string): string {
  if (!html.trim()) return '';
  const $ = loadFragment(html);
  removeComments($);
  removeFeedJunk($);
  $.root()
    .find('*')
    .filter((_, el) => DROP.has(el.tagName.toLowerCase()))
    .remove();

  for (const el of $.root().find('*').toArray()) {
    const tag = el.tagName.toLowerCase();
    const $el = $(el);

    if (tag === 'h1') {
      el.tagName = 'h2';
      el.attribs = {};
      continue;
    }
    // Block containers stay blocks (bare divs) so their text does not run
    // together; inline wrappers (span, font, …) are unwrapped below.
    if (BLOCK_CONTAINERS.has(tag)) {
      el.tagName = 'div';
      el.attribs = {};
      continue;
    }
    if (!KEEP.has(tag)) {
      $el.replaceWith($el.contents());
      continue;
    }

    if (tag === 'a') {
      const href = safeHref(el.attribs.href, baseUrl);
      if (!href) {
        $el.replaceWith($el.contents());
        continue;
      }
      const attrs: Record<string, string> = { href };
      if (el.attribs.title !== undefined) attrs.title = el.attribs.title;
      attrs.rel = 'noopener noreferrer';
      attrs.target = '_blank';
      el.attribs = attrs;
      continue;
    }

    if (tag === 'img') {
      let raw = el.attribs.src;
      if (raw === undefined || raw.trim().startsWith('data:')) {
        const lazy = LAZY_SRC.map((n) => el.attribs[n]).find(
          (v) => v !== undefined && v.trim() !== '',
        );
        if (lazy !== undefined) raw = lazy;
      }
      const src = safeSrc(raw, baseUrl);
      if (
        !src ||
        isTrackingImage(
          src,
          el.attribs.width ?? null,
          el.attribs.height ?? null,
        )
      ) {
        $el.remove();
        continue;
      }
      el.attribs = {
        src,
        ...cleanAttrs(el.attribs, ['alt', 'width', 'height', 'title']),
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
      };
      continue;
    }

    if (tag === 'td' || tag === 'th') {
      const attrs = cleanAttrs(el.attribs, ['colspan', 'rowspan']);
      for (const [k, v] of Object.entries(attrs)) {
        if (!/^\d{1,3}$/.test(v)) Reflect.deleteProperty(attrs, k);
      }
      el.attribs = attrs;
      continue;
    }

    el.attribs = {};
  }

  return $.html().trim();
}

/** The visible text of some HTML, whitespace collapsed, entities decoded. */
export function plainText(html: string): string {
  if (!html.trim()) return '';
  const $ = loadFragment(html);
  removeComments($);
  $.root()
    .find('*')
    .filter((_, el) => DROP.has(el.tagName.toLowerCase()))
    .remove();
  $(BLOCKS).before(' ').after(' ');
  return $.root().text().replace(/\s+/g, ' ').trim();
}

/** Words in the visible text: whitespace-separated runs with a letter or digit. */
export function wordCount(html: string): number {
  const text = plainText(html);
  if (!text) return 0;
  return text.split(' ').filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
}

/** A parsed node (domhandler's AnyNode, reached through cheerio's types). */
type FragmentNode = Parameters<CheerioAPI['contains']>[1];

/**
 * Keep the leading nodes of `nodes` that fit in `budget` characters of HTML.
 * The first node that does not fit is shrunk (an element keeps its tags and
 * the children that fit, a text node is cut at a word) and every node after it
 * is removed, so the result never ends inside a tag, an attribute or an entity.
 */
function keepWithin(
  $: CheerioAPI,
  nodes: FragmentNode[],
  budget: number,
): void {
  let left = budget;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const size = $.html(node).length;
    if (size <= left) {
      left -= size;
      continue;
    }
    for (const later of nodes.slice(i + 1)) $(later).remove();
    if ('data' in node && typeof node.data === 'string') {
      // Escaping can lengthen text; capHtml re-checks the total.
      node.data = node.data.slice(0, left).replace(/\s*\S*$/, '');
      if (!node.data) $(node).remove();
    } else if ('children' in node) {
      const shell = size - ($(node).html() ?? '').length;
      if (left > shell)
        keepWithin($, $(node).contents().toArray(), left - shell);
      else $(node).remove();
    } else {
      $(node).remove();
    }
    return;
  }
}

/**
 * Sanitised HTML cut to at most `maxChars` characters at a node boundary: never
 * mid-tag, mid-attribute or mid-entity, with every kept element closed.
 */
export function capHtml(html: string, maxChars: number): string {
  if (html.length <= maxChars) return html;
  let budget = maxChars;
  for (let attempt = 0; attempt < 5; attempt++) {
    const $ = loadFragment(html);
    keepWithin($, $.root().contents().toArray(), budget);
    const out = $.html().trim();
    if (out.length <= maxChars) return out;
    budget = Math.floor(budget * 0.9);
  }
  return '';
}
