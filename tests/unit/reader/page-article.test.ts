// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  articleFromHtml,
  PAGE_MIN_WORDS,
} from '../../../client/reader/pageArticle';

const PAGE_URL = 'https://news.example/2026/12/15/story';

function paragraphs(n: number): string {
  return Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i} of the story, with enough ordinary words in it to read like real reporting from the scene today.</p>`,
  ).join('\n');
}

function page(body: string): string {
  return `<!doctype html><html><head><title>Story</title>
<base href="https://cdn.other.example/">
<style>p { color: red }</style></head>
<body>
<nav><a href="/">Home</a><a href="/world">World</a></nav>
<article>
<h1>The headline</h1>
${body}
</article>
<footer>Copyright</footer>
</body></html>`;
}

describe('articleFromHtml', () => {
  it('cuts out the article and leaves the page furniture', () => {
    const html = articleFromHtml(page(paragraphs(12)), PAGE_URL);
    expect(html).not.toBeNull();
    expect(html).toContain('Paragraph 0 of the story');
    expect(html).toContain('Paragraph 11 of the story');
    expect(html).not.toContain('Copyright');
    expect(html).not.toContain('<style');
  });

  it("resolves links and pictures against the story's own address", () => {
    const html = articleFromHtml(
      page(
        `${paragraphs(6)}<p><img src="/pics/lead.jpg" alt="Lead"></p>
<p>More in <a href="../14/earlier">the earlier story</a>.</p>${paragraphs(6)}`,
      ),
      PAGE_URL,
    );
    expect(html).toContain('src="https://news.example/pics/lead.jpg"');
    expect(html).toContain('href="https://news.example/2026/12/14/earlier"');
  });

  it('removes scripts, handlers, frames, forms and inline styles', () => {
    const html = articleFromHtml(
      page(
        `${paragraphs(10)}
<p style="color:red" onclick="steal()">Styled <script>steal()</script>text.</p>
<iframe src="https://ads.example/frame"></iframe>
<form><input name="email"><button>Sign up</button></form>
<p><a href="javascript:steal()">bad link</a></p>`,
      ),
      PAGE_URL,
    );
    expect(html).not.toBeNull();
    for (const banned of [
      '<script',
      'onclick',
      'style=',
      '<iframe',
      '<form',
      '<input',
      '<button',
      'javascript:',
    ])
      expect(html).not.toContain(banned);
  });

  it(`a teaser under ${PAGE_MIN_WORDS} words is not an article`, () => {
    expect(articleFromHtml(page(paragraphs(3)), PAGE_URL)).toBeNull();
  });

  it('a page with no article at all gives null', () => {
    expect(
      articleFromHtml('<html><body><div></div></body></html>', PAGE_URL),
    ).toBeNull();
  });

  it('takes template quotes off a picture address (thisiswhyimbroke, 2026-12-18)', () => {
    const html = articleFromHtml(
      page(
        `<p><img src="'https://cdn.example/big.jpg'" alt="Big"></p>` +
          `<p><img src="{{::item.image}}" alt="Unrendered"></p>` +
          paragraphs(12),
      ),
      PAGE_URL,
    )!;
    expect(html).toContain('src="https://cdn.example/big.jpg"');
    expect(html).not.toContain('%27');
    expect(html).not.toContain('{{');
  });
});
