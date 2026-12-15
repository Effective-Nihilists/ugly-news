import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFeed } from '../../../server/reader/parseFeed';
import {
  capHtml,
  plainText,
  sanitizeHtml,
  wordCount,
} from '../../../server/reader/sanitize';

const BASE = 'https://site.example/posts/1';

describe('sanitizeHtml', () => {
  it('drops script, style, iframe, on* attributes and javascript: links', () => {
    const out = sanitizeHtml(
      `<p onclick="evil()" style="color:red" class="x" id="y">Hi
        <script>alert(1)</script><style>p{}</style>
        <iframe src="https://evil.example"></iframe>
        <object data="x"></object><embed src="x"><form><input></form>
        <svg><script>alert(2)</script></svg>
        <a href="javascript:alert(3)">js</a>
        <a href=" JaVaScRiPt:alert(4)">js2</a>
        <a href="data:text/html,hi">data</a>
        <img src="javascript:alert(5)" alt="bad">
        <img src="data:image/png;base64,AAAA" alt="inline">
        <!-- a comment -->
      </p>`,
      BASE,
    );
    expect(out).not.toMatch(
      /script|style=|<style|iframe|object|embed|<form|<input|<svg|onclick|javascript|data:|class=|id=|comment/i,
    );
    expect(out).toContain('Hi');
    // The text of a dropped link stays; only the <a> goes.
    expect(out).toContain('js');
    expect(out).not.toContain('<img');
  });

  it('keeps p, a, img, lists, blockquote, pre, code, table, figure, h2-h6', () => {
    const html = `<h2>H2</h2><h3>H3</h3><h4>H4</h4><h5>H5</h5><h6>H6</h6>
      <p>para <strong>b</strong> <em>i</em> <a href="https://a.example/x" title="t">link</a></p>
      <ul><li>one</li></ul><ol><li>two</li></ol>
      <blockquote>q</blockquote><pre><code>c</code></pre>
      <table><thead><tr><th colspan="2">h</th></tr></thead><tbody><tr><td rowspan="2" style="x">d</td></tr></tbody></table>
      <figure><img src="https://i.example/a.jpg" alt="A" width="10" height="20" title="T"><figcaption>cap</figcaption></figure>`;
    const out = sanitizeHtml(html, BASE);
    for (const tag of [
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'strong',
      'em',
      'a',
      'ul',
      'ol',
      'li',
      'blockquote',
      'pre',
      'code',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'figure',
      'img',
      'figcaption',
    ]) {
      expect(out, tag).toContain(`<${tag}`);
    }
    expect(out).toContain('colspan="2"');
    expect(out).toContain('rowspan="2"');
    expect(out).toContain('alt="A"');
    expect(out).toContain('width="10"');
    expect(out).toContain('height="20"');
    expect(out).toContain('title="T"');
    expect(out).toContain('title="t"');
  });

  it('turns h1 into h2, block containers into bare divs, and unwraps inline ones', () => {
    const out = sanitizeHtml(
      '<div class="w"><h1>Big</h1><span style="x">s</span><font>f</font></div><section id="a">one</section><article>two</article>',
      BASE,
    );
    expect(out).toBe('<div><h2>Big</h2>sf</div><div>one</div><div>two</div>');
  });

  it('adds rel="noopener noreferrer" target="_blank" to links and loading="lazy" referrerpolicy="no-referrer" to images', () => {
    const out = sanitizeHtml(
      '<a href="https://a.example/" target="_self" rel="opener">x</a><img src="https://i.example/a.jpg">',
      BASE,
    );
    expect(out).toContain(
      '<a href="https://a.example/" rel="noopener noreferrer" target="_blank">x</a>',
    );
    expect(out).toContain(
      '<img src="https://i.example/a.jpg" loading="lazy" referrerpolicy="no-referrer">',
    );
  });

  it('resolves relative links and images against the base url, keeps mailto', () => {
    const out = sanitizeHtml(
      '<a href="../2">rel</a><a href="mailto:a@b.example">m</a><a href="#top">frag</a><img src="/i/a.png"><img src="//cdn.example/b.png">',
      BASE,
    );
    expect(out).toContain('href="https://site.example/2"');
    expect(out).toContain('href="mailto:a@b.example"');
    expect(out).toContain('href="https://site.example/posts/1#top"');
    expect(out).toContain('src="https://site.example/i/a.png"');
    expect(out).toContain('src="https://cdn.example/b.png"');
  });

  it('strips srcset and uses a lazy-load data-src when src is missing', () => {
    const out = sanitizeHtml(
      '<picture><source srcset="https://i.example/a.webp"><img src="https://i.example/a.jpg" srcset="https://i.example/a2.jpg 2x" sizes="100vw"></picture><img data-src="https://i.example/lazy.jpg" src="data:image/gif;base64,R0lG">',
      BASE,
    );
    expect(out).not.toMatch(/srcset|sizes|<source|<picture/);
    expect(out).toContain('src="https://i.example/a.jpg"');
    expect(out).toContain('src="https://i.example/lazy.jpg"');
  });

  it('removes "Read the rest" and feedflare junk', () => {
    const out = sanitizeHtml(
      `<p>Story.</p><p><a href="https://boingboing.net/x">Read the rest </a></p>
       <div class="feedflare"><a href="http://feeds.feedburner.com/~ff/x?a=1"><img src="http://feeds.feedburner.com/~ff/x?d=2" border="0"></a></div>
       <img src="http://feeds.feedburner.com/~r/x/~4/abc" height="1" width="1" alt="">
       <img src="https://i.example/real.jpg" alt="real">
       <a href="https://a.example/">Read the rest of the article</a>`,
      'https://boingboing.net/feed',
    );
    expect(out).not.toMatch(/Read the rest </);
    expect(out).not.toMatch(/feedflare|feedburner/);
    expect(out).toContain('real.jpg');
    // Only the exact phrase goes; a longer link text is real content.
    expect(out).toContain('Read the rest of the article');
  });

  it('removes social share buttons', () => {
    const out = sanitizeHtml(
      '<p>Text</p><a class="slashpop" href="http://twitter.com/home?status=x"><img src="https://a.fsdn.com/sd/twitter_icon_large.png"></a><a href="http://www.facebook.com/sharer.php?u=x">f</a>',
      BASE,
    );
    expect(out).toBe('<p>Text</p>');
  });

  it('writes characters as UTF-8, escaping only markup', () => {
    expect(
      sanitizeHtml(
        '<p>it&#8217;s &mdash; caf&eacute; &amp; &lt;b&gt;</p>',
        BASE,
      ),
    ).toBe('<p>it’s — café &amp; &lt;b&gt;</p>');
  });

  it('cleans a real Boing Boing item', () => {
    const xml = readFileSync(
      join(__dirname, 'fixtures', 'boingboing.xml'),
      'utf8',
    );
    const items = parseFeed(xml, 'https://boingboing.net/feed', Date.now());
    const withRest = items.find((i) => /Read the rest/.test(i.html));
    expect(withRest).toBeDefined();
    const out = sanitizeHtml(withRest!.html, withRest!.url!);
    expect(out).not.toContain('Read the rest');
    expect(out.length).toBeGreaterThan(0);
  });
});

describe('plainText and wordCount', () => {
  it('reads text with entities decoded and blocks separated', () => {
    expect(
      plainText(
        '<p>Hello&nbsp;<b>there</b></p><p>Tom &amp; Jerry</p><script>x()</script><ul><li>a</li><li>b</li></ul>',
      ),
    ).toBe('Hello there Tom & Jerry a b');
    expect(plainText('')).toBe('');
    expect(plainText('line<br>break')).toBe('line break');
  });

  it('counts words', () => {
    expect(wordCount('<p>One two</p><p>three, four.</p>')).toBe(4);
    expect(wordCount('')).toBe(0);
    expect(wordCount('<img src="https://i.example/a.jpg">')).toBe(0);
  });
});

describe('capHtml', () => {
  const html = sanitizeHtml(
    Array.from(
      { length: 400 },
      (_, i) =>
        `<p>Para ${i} with <a href="https://site.example/a?x=${i}&amp;y=2">a link &amp; more</a> and <img src="https://site.example/p${i}.jpg" alt="pic ${i}"> text.</p>`,
    ).join(''),
    BASE,
  );

  it('returns short HTML unchanged', () => {
    expect(capHtml('<p>hi</p>', 100)).toBe('<p>hi</p>');
  });

  it('never cuts inside a tag, attribute or entity, at any length', () => {
    for (let max = 50; max < 5_000; max += 97) {
      const out = capHtml(html, max);
      expect(out.length).toBeLessThanOrEqual(max);
      // Well formed: parsing and sanitising again changes nothing.
      expect(sanitizeHtml(out, BASE)).toBe(out);
      expect(out).not.toMatch(/<[^>]*$/);
      expect(out).not.toMatch(/&[a-z]*$/);
    }
  });

  it('keeps the leading content and closes the element it cuts into', () => {
    const one = sanitizeHtml(
      `<div><p>${'word '.repeat(2_000)}</p></div>`,
      BASE,
    );
    const out = capHtml(one, 1_000);
    expect(out.startsWith('<div><p>word word')).toBe(true);
    expect(out.endsWith('word</p></div>')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(1_000);
  });
});
