// Cuts the article out of a story page's rendered HTML and cleans it:
// Readability, then DOMPurify. Loaded only inside Ugly Studio
// (studioArticle.ts), so phones never download either library.
import { Readability } from '@mozilla/readability';
import DOMPurify from 'dompurify';

/** Under this many words the page is a teaser, a paywall or a cookie wall. */
export const PAGE_MIN_WORDS = 150;

function wordCount(text: string): number {
  const words = text.trim().split(/\s+/);
  return words[0] === '' ? 0 : words.length;
}

/**
 * The article in a page's rendered HTML, cleaned, or null when there is none
 * (Readability found nothing, or it is too short to be the story). Links and
 * pictures are made absolute against `pageUrl`.
 */
export function articleFromHtml(html: string, pageUrl: string): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Readability resolves relative addresses against the document's base.
  for (const old of Array.from(doc.querySelectorAll('base'))) old.remove();
  const base = doc.createElement('base');
  base.setAttribute('href', pageUrl);
  doc.head.prepend(base);

  const article = new Readability(doc).parse();
  if (
    !article?.content ||
    wordCount(article.textContent ?? '') < PAGE_MIN_WORDS
  )
    return null;
  const clean = DOMPurify.sanitize(article.content, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'style',
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'iframe',
      'object',
      'embed',
      'video',
      'audio',
    ],
    FORBID_ATTR: ['style', 'class', 'id'],
  });
  return clean.trim() === '' ? null : clean;
}
