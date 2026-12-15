import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeFeedBytes,
  NotAFeedError,
  parseFeed,
} from '../../../server/reader/parseFeed';

const FIXTURES = join(__dirname, 'fixtures');
// Fixtures were saved on 2026-12-14; a fixed clock keeps the future-date clamp
// out of the assertions that are about something else.
const NOW = Date.parse('2026-12-16T00:00:00Z');

function bytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

function parse(name: string, feedUrl = 'https://example.com/feed') {
  return parseFeed(decodeFeedBytes(bytes(name), null), feedUrl, NOW);
}

function rss(items: string, extraNs = ''): string {
  return `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"${extraNs}><channel><title>T</title>${items}</channel></rss>`;
}

describe('parseFeed', () => {
  it('reads RSS 1.0 (rdf:RDF) items', () => {
    const slashdot = parse('slashdot.xml');
    expect(slashdot.length).toBeGreaterThan(5);
    expect(slashdot[0]!.title).toBe(
      "Wikimedia's Hardware Costs Have Tripled Since December 2025",
    );
    expect(slashdot[0]!.url).toMatch(/^https:\/\/news\.slashdot\.org\/story\//);
    expect(slashdot[0]!.author).toBe('BeauHD');
    expect(slashdot[0]!.publishedAt).toBe(Date.parse('2026-12-15T01:00:00Z'));

    const dw = parse('dw.xml');
    expect(dw.length).toBeGreaterThan(5);
    expect(dw.every((i) => i.url?.startsWith('https://www.dw.com/'))).toBe(
      true,
    );
    expect(dw.map((i) => i.title)).toContain(
      "India's young traders are betting on quick money, big risks",
    );
  });

  it('decodes a Latin-1 feed by its XML declaration', () => {
    // Slashdot declares ISO-8859-1; no item may carry a U+FFFD replacement.
    const all = parse('slashdot.xml');
    expect(all.some((i) => i.html.includes('�'))).toBe(false);
  });

  it('keeps items with no text (xkcd, Cool Material)', () => {
    expect(parse('xkcd-rss.xml')).toHaveLength(5);
    expect(parse('xkcd-atom.xml')).toHaveLength(5);
    const cool = parse('coolmaterial.xml');
    expect(cool).toHaveLength(16);
    expect(cool[0]!.title).toBe('Great Gifts. Better Prices.');
    expect(cool[0]!.html).toBe('');
  });

  it('returns every item of every saved feed', () => {
    const counts: Record<string, number> = {
      'boingboing.xml': 30,
      'dailywtf.xml': 15,
      'uncrate.xml': 15,
      'verge-atom.xml': 10,
      'dw.xml': 11,
      'slashdot.xml': 15,
    };
    for (const [name, n] of Object.entries(counts)) {
      expect(parse(name), name).toHaveLength(n);
    }
  });

  it('uses guid as the link when there is no <link> (Uncrate)', () => {
    const items = parse('uncrate.xml');
    expect(items[0]!.url).toMatch(/^https:\/\/uncrate\.com\//);
    expect(items[0]!.guid).toBe(items[0]!.url);
  });

  it('keeps short English items (Politico: all 30)', () => {
    expect(parse('politico.xml')).toHaveLength(30);
  });

  it('gives every item a distinct guid', () => {
    for (const name of [
      'boingboing.xml',
      'politico.xml',
      'coolmaterial.xml',
      'slashdot.xml',
      'verge-atom.xml',
    ]) {
      const guids = parse(name).map((i) => i.guid);
      expect(new Set(guids).size, name).toBe(guids.length);
      expect(guids.every((g) => g.length > 0)).toBe(true);
    }
  });

  it('returns publishedAt null when an item has no date', () => {
    const [item] = parseFeed(
      rss(
        '<item><title>Undated</title><link>https://a.example/1</link></item>',
      ),
      'https://a.example/feed',
      NOW,
    );
    expect(item!.publishedAt).toBeNull();
    const [bad] = parseFeed(
      rss('<item><title>x</title><pubDate>not a date</pubDate></item>'),
      'https://a.example/feed',
      NOW,
    );
    expect(bad!.publishedAt).toBeNull();
  });

  it('clamps future dates', () => {
    const future = new Date(NOW + 3 * 86_400_000).toUTCString();
    const [item] = parseFeed(
      rss(`<item><title>Soon</title><pubDate>${future}</pubDate></item>`),
      'https://a.example/feed',
      NOW,
    );
    expect(item!.publishedAt).toBe(NOW);
  });

  it('resolves relative links and image urls against the feed url', () => {
    const [item] = parseFeed(
      rss(
        '<item><title>R</title><link>/posts/1</link><media:content url="../img/a.jpg" medium="image"/></item>',
      ),
      'https://a.example/blog/feed/',
      NOW,
    );
    expect(item!.url).toBe('https://a.example/posts/1');
    expect(item!.imageUrl).toBe('https://a.example/blog/img/a.jpg');
  });

  it('drops links that are not http(s)', () => {
    const [item] = parseFeed(
      rss('<item><title>J</title><link>javascript:alert(1)</link></item>'),
      'https://a.example/feed',
      NOW,
    );
    expect(item!.url).toBeNull();
  });

  it('reads Atom {#text} title and summary nodes', () => {
    const verge = parse('verge-atom.xml');
    expect(verge[0]!.title).toBe(
      'State AGs sue to block federal rule governing sports betting on prediction markets',
    );
    expect(verge[0]!.url).toBe(
      'https://www.theverge.com/policy/1056094/states-sue-cftc-block-federal-rule',
    );
    expect(verge[0]!.author).toBe('Emma Roth');
    expect(verge[0]!.guid).toBe('https://www.theverge.com/?p=1056094');
    expect(verge[0]!.html).toContain('<figure>');
    expect(verge[0]!.publishedAt).toBe(Date.parse('2026-12-14T18:29:12-05:00'));

    const xkcd = parse('xkcd-atom.xml');
    expect(xkcd[0]!.title).toBe('Christmas Shipping');
    expect(xkcd[0]!.html).toContain('<img');
    expect(xkcd[0]!.imageUrl).toBe(
      'https://imgs.xkcd.com/store_news/news_christmas_2026_2x.png',
    );

    const [typed] = parseFeed(
      '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">A &amp;amp; B &lt;em&gt;now&lt;/em&gt;</title><id>tag:x,1</id><summary type="html">&lt;p&gt;Hi&lt;/p&gt;</summary><link rel="self" href="https://a.example/self"/><link rel="alternate" href="https://a.example/post"/></entry></feed>',
      'https://a.example/atom',
      NOW,
    );
    expect(typed!.title).toBe('A & B now');
    expect(typed!.html).toBe('<p>Hi</p>');
    expect(typed!.url).toBe('https://a.example/post');
  });

  it('decodes entities in titles and attribute urls', () => {
    const bb = parse('boingboing.xml');
    expect(bb.every((i) => !/&#\d+;|&amp;/.test(i.title))).toBe(true);
    expect(bb[0]!.imageUrl).toContain('&quality=89');
  });

  it('takes the image from media:content, media:thumbnail, enclosure, then the first <img>', () => {
    const feed = rss(`
      <item><title>1</title><guid>1</guid>
        <media:content url="https://i.example/content.jpg" medium="image"/>
        <media:thumbnail url="https://i.example/thumb.jpg"/>
        <enclosure url="https://i.example/enc.jpg" type="image/jpeg"/>
        <description>&lt;img src="https://i.example/inline.jpg"&gt;</description></item>
      <item><title>2</title><guid>2</guid>
        <media:thumbnail url="https://i.example/thumb.jpg"/>
        <enclosure url="https://i.example/enc.jpg" type="image/jpeg"/>
        <description>&lt;img src="https://i.example/inline.jpg"&gt;</description></item>
      <item><title>3</title><guid>3</guid>
        <enclosure url="https://i.example/a.mp3" type="audio/mpeg"/>
        <enclosure url="https://i.example/enc.jpg" type="image/jpeg"/>
        <description>&lt;img src="https://i.example/inline.jpg"&gt;</description></item>
      <item><title>4</title><guid>4</guid>
        <content:encoded><![CDATA[<p>x</p><img src="/rel/inline.jpg">]]></content:encoded></item>
      <item><title>5</title><guid>5</guid><description>no picture</description></item>`);
    expect(
      parseFeed(feed, 'https://i.example/feed', NOW).map((i) => i.imageUrl),
    ).toEqual([
      'https://i.example/content.jpg',
      'https://i.example/thumb.jpg',
      'https://i.example/enc.jpg',
      'https://i.example/rel/inline.jpg',
      null,
    ]);
    expect(parse('politico.xml')[0]!.imageUrl).toMatch(
      /^https:\/\/static\.politico\.com\/.*\.jpg$/,
    );
    expect(parse('uncrate.xml')[0]!.imageUrl).toMatch(
      /^https:\/\/uncrate\.com\/assets_c\/.*\.jpg$/,
    );
  });

  it('decodes entities in inline image urls and skips share-button icons', () => {
    const wtf = parse('dailywtf.xml')[0]!;
    expect(wtf.imageUrl).toMatch(/^https:\/\/upload\.wikimedia\.org\//);
    expect(wtf.imageUrl).not.toContain('&amp;');
    // Slashdot's only <img>s are its Twitter/Facebook share buttons.
    const slashdot = parse('slashdot.xml');
    expect(slashdot.some((i) => i.imageUrl?.includes('fsdn.com/sd/'))).toBe(
      false,
    );
  });

  it('ignores tracking-pixel images', () => {
    const [item] = parseFeed(
      rss(`<item><title>p</title><guid>p</guid><content:encoded><![CDATA[
        <img src="https://feeds.feedburner.com/~r/x/~4/abc" height="1" width="1">
        <img src="https://stats.example/pixel.gif">
        <img src="https://i.example/tiny.png" width="1" height="1">
        <img src="https://i.example/real.jpg">]]></content:encoded></item>`),
      'https://i.example/feed',
      NOW,
    );
    expect(item!.imageUrl).toBe('https://i.example/real.jpg');
  });

  it('falls back to title and date for the guid when there is no guid or link', () => {
    const [a] = parseFeed(
      rss(
        '<item><title>Only a title</title><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item>',
      ),
      'https://a.example/feed',
      NOW,
    );
    expect(a!.guid).toContain('Only a title');
    expect(a!.url).toBeNull();
  });

  it('returns no items for a feed with an empty channel', () => {
    expect(parseFeed(rss(''), 'https://a.example/feed', NOW)).toEqual([]);
  });

  it('throws NotAFeedError for an HTML page', () => {
    expect(() =>
      parseFeed(
        decodeFeedBytes(bytes('not-a-feed.html'), 'text/html'),
        'https://uncrate.com/feed/',
        NOW,
      ),
    ).toThrow(NotAFeedError);
    expect(() => parseFeed('', 'https://a.example/', NOW)).toThrow(
      NotAFeedError,
    );
    expect(() => parseFeed('{"items":[]}', 'https://a.example/', NOW)).toThrow(
      NotAFeedError,
    );
  });
});

describe('Atom type="xhtml"', () => {
  it('reads xhtml titles and content as markup, not as empty', () => {
    const items = parse('atom-xhtml.xml', 'https://example.com/feed.atom');
    expect(items.map((i) => i.title)).toEqual([
      'Less is more & better',
      'Only a summary',
      'Escaped title',
    ]);
    expect(items[0]!.html).toContain('<p>The first paragraph with');
    expect(items[0]!.html).toContain('<a href="/about">a link</a>');
    expect(items[0]!.imageUrl).toBe('https://example.com/pics/lead.jpg');
    expect(items[1]!.html).toContain('<strong>summary</strong>');
    expect(items[2]!.html).toBe('<p>Escaped HTML body.</p>');
  });
  it('an empty self-closed xhtml element does not swallow the next entry', () => {
    const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title><id>1</id><link href="https://example.com/1"/><content type="xhtml"/></entry><entry><title>Two</title><id>2</id><link href="https://example.com/2"/><content type="xhtml"><div>Body two</div></content></entry></feed>`;
    const items = parseFeed(feed, 'https://example.com/feed', NOW);
    expect(items.map((i) => i.title)).toEqual(['One', 'Two']);
    expect(items[0]!.html).toBe('');
    expect(items[1]!.html).toBe('<div>Body two</div>');
  });
});

describe('decodeFeedBytes', () => {
  it('prefers the Content-Type charset, then the XML declaration, then UTF-8', () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]); // "café" in Latin-1
    expect(decodeFeedBytes(latin1, 'text/xml; charset=iso-8859-1')).toBe(
      'café',
    );
    const declared = new TextEncoder().encode(
      '<?xml version="1.0" encoding="ISO-8859-1"?><x>',
    );
    const withE9 = new Uint8Array([...declared, 0xe9, 0x3c, 0x2f, 0x78, 0x3e]);
    expect(decodeFeedBytes(withE9, null)).toContain('é</x>');
    expect(decodeFeedBytes(new TextEncoder().encode('ü'), null)).toBe('ü');
    // A UTF-8 BOM is dropped so the XML parser sees `<` first.
    expect(
      decodeFeedBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c]), null),
    ).toBe('<');
  });
});
