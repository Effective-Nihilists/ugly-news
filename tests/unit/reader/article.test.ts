import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ARTICLE_MAX_HTML_CHARS,
  fetchArticle,
} from '../../../server/reader/article';
import { wordCount } from '../../../server/reader/sanitize';
import type { SafeFetchResult } from '../../../server/reader/safeFetch';

const URL_ = 'https://news.example/2026/12/story';

const page = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function fetcherOf(
  body: string,
  status = 200,
  type = 'text/html; charset=utf-8',
) {
  return vi.fn(
    (_url: string, _o: { maxBytes: number }): Promise<SafeFetchResult> =>
      Promise.resolve({
        status,
        url: URL_,
        headers: new Headers({ 'content-type': type }),
        bytes: new TextEncoder().encode(body),
      }),
  );
}

const words = (n: number): string =>
  Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

describe('fetchArticle', () => {
  it('fetchArticle keeps paragraphs, pictures, links, lists, quotes, code and tables', async () => {
    const r = await fetchArticle(URL_, fetcherOf(page('article.html')));
    expect(r).not.toBeNull();
    const html = r?.html ?? '';
    expect(html).toContain('<p>The reader keeps');
    expect(html).toContain(
      '<img src="https://news.example/pics/lead.jpg" alt="The lead picture"',
    );
    expect(html).toContain('<figcaption>A caption</figcaption>');
    expect(html).toContain('href="https://example.org/source"');
    expect(html).not.toContain('onclick');
    expect(html).toContain('<li>First point</li>');
    expect(html).toContain('<ol>');
    expect(html).toContain(
      '<blockquote>A quotation worth keeping.</blockquote>',
    );
    expect(html).toContain('<pre><code>const answer = 42;</code></pre>');
    expect(html).toContain('<td>Alpha</td>');
    // Page furniture is gone, inside the article and out.
    for (const junk of [
      'SITE NAVIGATION',
      'Site header',
      'SHARE THIS',
      'RELATED STORIES',
      'ADVERTISEMENT',
      'READER COMMENTS',
      'SIDEBAR CONTENT',
      'SITE FOOTER',
      'tracker',
    ])
      expect(html).not.toContain(junk);
    expect(wordCount(html)).toBeGreaterThanOrEqual(150);
  });

  it('fetchArticle returns null for a 403 and for a cookie-wall page under 150 words', async () => {
    expect(
      await fetchArticle(URL_, fetcherOf(page('article.html'), 403)),
    ).toBeNull();
    expect(
      await fetchArticle(URL_, fetcherOf(page('cookie-wall.html'))),
    ).toBeNull();
  });

  it('returns null for a page that is not HTML, and when the fetch throws', async () => {
    expect(
      await fetchArticle(
        URL_,
        fetcherOf(page('article.html'), 200, 'application/pdf'),
      ),
    ).toBeNull();
    const failing = vi.fn(() => Promise.reject(new Error('blocked')));
    expect(await fetchArticle(URL_, failing)).toBeNull();
  });

  it('uses JSON-LD articleBody when it has 150+ words', async () => {
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', 'name': 'x' },
        {
          '@type': 'NewsArticle',
          'articleBody': `${words(80)}\n\n${words(80)} <b>&`,
        },
      ],
    });
    const html = `<html><head><script type="application/ld+json">${ld}</script></head>
      <body><main><p>Teaser only.</p></main></body></html>`;
    const r = await fetchArticle(URL_, fetcherOf(html));
    expect(r?.html.match(/<p>/g)).toHaveLength(2);
    expect(r?.html).toContain('&lt;b&gt;&amp;');
    expect(r?.html).not.toContain('Teaser only');
  });

  it('ignores short or broken JSON-LD and falls back to the page', async () => {
    const html = `<html><head>
      <script type="application/ld+json">{ not json</script>
      <script type="application/ld+json">[{"articleBody": "too short"}]</script>
      </head><body><div class="entry-content"><p>${words(160)}</p></div></body></html>`;
    const r = await fetchArticle(URL_, fetcherOf(html));
    expect(r?.html).toContain('word159');
    expect(r?.html).not.toContain('too short');
  });

  it('an article too long to store is left to the preview', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const para = `<p>${words(200)}</p>`;
    const body = para.repeat(
      Math.ceil(ARTICLE_MAX_HTML_CHARS / para.length) + 1,
    );
    const r = await fetchArticle(
      URL_,
      fetcherOf(`<html><body><article>${body}</article></body></html>`),
    );
    expect(r).toBeNull();
    expect(String(warn.mock.calls[0]?.[0])).toContain('showing the preview');
    warn.mockRestore();
  });
});
