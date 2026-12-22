// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { prepareStoryHtml } from '../../../client/reader/ReaderView';

const FEED_IMG =
  'https://i0.wp.com/www.geeksaresexy.net/wp-content/uploads/2023/06/death.jpg?resize=640%2C640&amp;ssl=1';
const LEAD_SRC =
  'https://i0.wp.com/www.geeksaresexy.net/wp-content/uploads/2023/06/death.jpg?resize=640%2C640&ssl=1';
const STORED = 'https://news.ugly.bot/public/img/abc.webp';

describe('prepareStoryHtml lead picture', () => {
  const html = `<p><img src="${FEED_IMG}"></p><p>[Source: <a href="https://x.com">@colmscomics</a>]</p>`;

  it('drops the picture the lead already shows, and its empty paragraph', () => {
    const out = prepareStoryHtml(html, [STORED, LEAD_SRC]);
    expect(out).not.toContain('<img');
    expect(out.startsWith('<p>[Source:')).toBe(true);
  });

  it('keeps it when no lead is drawn', () => {
    expect(prepareStoryHtml(html, [])).toContain('<img');
  });

  it('keeps a paragraph that still has text', () => {
    const out = prepareStoryHtml(`<p>Look: <img src="${FEED_IMG}"> nice</p>`, [
      LEAD_SRC,
    ]);
    expect(out).toContain('Look:');
    expect(out).not.toContain('<img');
  });
});

it('collapses adjacent sizes of inline photos and preserves later references', () => {
  const photo = '<p><img src="https://example.org/flowers.jpg"></p>';
  const small = photo.replace('flowers.jpg', 'flowers-320x400.jpg');
  const result = prepareStoryHtml(photo + small + '<p>More</p>' + photo);
  expect(result.match(/<img/g)).toHaveLength(2);
  expect(result).not.toContain('320x400');
});
