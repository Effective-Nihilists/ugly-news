import { describe, expect, it, vi } from 'vitest';
import { discoverFeed } from '../../../server/reader/discover';
import type { SafeFetchResult } from '../../../server/reader/safeFetch';

const NOW = Date.UTC(2026, 11, 14, 12);
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example Blog</title><link>https://example.com/</link>
<item><title>One</title><link>https://example.com/1</link><guid>1</guid><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Two</title><link>https://example.com/2</link><guid>2</guid><pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Three</title><link>https://example.com/3</link><guid>3</guid><pubDate>Wed, 03 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Four</title><link>https://example.com/4</link><guid>4</guid><pubDate>Thu, 04 Dec 2026 10:00:00 GMT</pubDate></item>
</channel></rss>`;

function res(url: string, body: string, type = 'text/html'): SafeFetchResult {
  return {
    status: 200,
    url,
    headers: new Headers({ 'content-type': type }),
    bytes: new TextEncoder().encode(body),
  };
}
const notFound = (url: string): SafeFetchResult => ({
  ...res(url, 'nope'),
  status: 404,
});

function fetcherOf(pages: Record<string, SafeFetchResult>) {
  return vi.fn(async (url: string) => pages[url] ?? notFound(url));
}

describe('discoverFeed', () => {
  it('finds the feed from <link rel="alternate"> on a page', async () => {
    const f = fetcherOf({
      'https://example.com/': res(
        'https://example.com/',
        '<html><head><link rel="alternate" type="application/rss+xml" href="/custom.xml"></head></html>',
      ),
      'https://example.com/custom.xml': res(
        'https://example.com/custom.xml',
        RSS,
        'application/rss+xml',
      ),
    });
    const r = await discoverFeed('example.com', f, NOW);
    expect(r).toMatchObject({
      feedUrl: 'https://example.com/custom.xml',
      name: 'Example Blog',
      siteUrl: 'https://example.com/',
    });
    if ('error' in r) throw new Error('unreachable');
    expect(r.preview.map((p) => p.title)).toEqual(['Four', 'Three', 'Two']);
  });

  it('tries /feed, /rss, /feed.xml, /atom.xml, /index.xml when the page has no link', async () => {
    const f = fetcherOf({
      'https://example.com/': res('https://example.com/', '<html></html>'),
      'https://example.com/atom.xml': res(
        'https://example.com/atom.xml',
        RSS,
        'application/xml',
      ),
    });
    const r = await discoverFeed('https://example.com/', f, NOW);
    expect(r).toMatchObject({ feedUrl: 'https://example.com/atom.xml' });
    const tried = f.mock.calls.map((c) => c[0]);
    expect(tried).toEqual([
      'https://example.com/',
      'https://example.com/feed',
      'https://example.com/rss',
      'https://example.com/feed.xml',
      'https://example.com/atom.xml',
    ]);
  });

  it('accepts a pasted feed address directly', async () => {
    const f = fetcherOf({
      'https://example.com/rss.xml': res(
        'https://example.com/rss.xml',
        RSS,
        'application/rss+xml',
      ),
    });
    const r = await discoverFeed('https://example.com/rss.xml', f, NOW);
    expect(r).toMatchObject({ feedUrl: 'https://example.com/rss.xml' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('returns no-feed for a page with none', async () => {
    const f = fetcherOf({
      'https://example.com/': res('https://example.com/', '<html>hi</html>'),
    });
    expect(await discoverFeed('example.com', f, NOW)).toEqual({
      error: 'no-feed',
    });
  });

  it('returns unreachable when the page cannot be fetched', async () => {
    const f = vi.fn(async () => {
      throw new Error('dns');
    });
    expect(await discoverFeed('example.com', f, NOW)).toEqual({
      error: 'unreachable',
    });
  });

  it('decodes numeric entities in the feed name', async () => {
    const xml = RSS.replace(
      'Example Blog',
      'Tom&#8217;s &#x2019;Blog&#x2019; &amp; Co',
    );
    const f = fetcherOf({
      'https://example.com/rss.xml': res('https://example.com/rss.xml', xml),
    });
    const r = await discoverFeed('https://example.com/rss.xml', f, NOW);
    if ('error' in r) throw new Error(r.error);
    expect(r.name).toBe('Tom\u2019s \u2019Blog\u2019 & Co');
  });

  it('falls back to the origin for a non-http siteUrl', async () => {
    const xml = RSS.replace(
      'https://example.com/</link>',
      'javascript:alert(1)</link>',
    );
    const f = fetcherOf({
      'https://example.com/rss.xml': res('https://example.com/rss.xml', xml),
    });
    const r = await discoverFeed('https://example.com/rss.xml', f, NOW);
    if ('error' in r) throw new Error(r.error);
    expect(r.siteUrl).toBe('https://example.com/');
  });

  it('caps the name at 200 characters and drops a huge siteUrl', async () => {
    const xml = RSS.replace('Example Blog', 'N'.repeat(5000)).replace(
      'https://example.com/</link>',
      'https://example.com/' + 'p'.repeat(3000) + '</link>',
    );
    const f = fetcherOf({
      'https://example.com/rss.xml': res('https://example.com/rss.xml', xml),
    });
    const r = await discoverFeed('https://example.com/rss.xml', f, NOW);
    if ('error' in r) throw new Error(r.error);
    expect(r.name).toHaveLength(200);
    expect(r.siteUrl).toBe('https://example.com/');
  });

  const nameOf = async (title: string) => {
    const xml = RSS.replace('Example Blog', title);
    const f = fetcherOf({
      'https://example.com/rss.xml': res('https://example.com/rss.xml', xml),
    });
    const r = await discoverFeed('https://example.com/rss.xml', f, NOW);
    if ('error' in r) throw new Error(r.error);
    return r.name;
  };

  it.each(['&#0;', '&#1;', '&#xD800;', '&#xDFFF;', '&#x110000;', '&#x85;'])(
    'leaves an unsafe numeric entity %s as literal text',
    async (entity) => {
      expect(await nameOf(`A${entity}B`)).toBe(`A${entity}B`);
    },
  );

  it('drops bidi overrides and raw control characters from the name', async () => {
    expect(await nameOf('A\u202EB\u2066C\u2069D\u0001E\u0085F&#x202E;G')).toBe(
      'ABCDEFG',
    );
  });

  it('decodes entities in a single pass', async () => {
    expect(await nameOf('a &#38;amp; b &amp;lt; c')).toBe('a &amp; b &lt; c');
  });

  it('cuts the name at 200 without splitting a surrogate pair', async () => {
    const name = await nameOf('x'.repeat(199) + '\u{1F600}'.repeat(3));
    expect(name).toBe('x'.repeat(199));
    expect(name.length).toBe(199);
    const exact = await nameOf('x'.repeat(198) + '\u{1F600}');
    expect(exact).toBe('x'.repeat(198) + '\u{1F600}');
  });
});
