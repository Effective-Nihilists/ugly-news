import { describe, expect, it } from 'vitest';
import {
  digestEmail,
  MAX_STORIES,
  parseReading,
} from '../../../server/reader/newsletterRead';

describe('digestEmail', () => {
  it('gives links and pictures ids, drops logos, keeps blocks on lines', () => {
    const d = digestEmail(
      '<style>p{}</style><h1>Big news</h1>' +
        '<p>Read <a href="https://a.example/1">the story</a> and ' +
        '<a href="https://a.example/1">again</a>.</p>' +
        '<img src="https://img.example/logo.png" width="100">' +
        '<img src="https://img.example/hero.jpg" width="600">' +
        '<p><a href="mailto:x@y.z">mail us</a></p>',
      null,
    );
    expect(d.links).toEqual(['https://a.example/1']);
    expect(d.images).toEqual(['https://img.example/hero.jpg']);
    expect(d.text).toBe(
      'Big news\nRead [the story](L1) and [again](L1).\n[image I1] mail us',
    );
  });

  it('reads a text-only email', () => {
    const d = digestEmail(null, 'See https://a.example/x now.');
    expect(d).toEqual({
      text: 'See (L1) now.',
      links: ['https://a.example/x'],
      images: [],
    });
  });
});

describe('parseReading', () => {
  const digest = {
    text: '',
    links: ['https://a.example/1'],
    images: ['https://img.example/a.jpg'],
  };

  it('maps ids back to addresses and cleans the words', () => {
    const r = parseReading(
      'Here you go:\n```json\n' +
        JSON.stringify({
          kind: 'news',
          stories: [
            {
              title: ' Big  news ',
              text: 'One [link](L1) here.\n\nTwo [image I1]',
              link: 'L1',
              image: 'I1',
            },
            { title: 'No words', text: '  ', link: null, image: null },
            { title: 'Bad ids', text: 'Hi', link: 'L9', image: 'X1' },
          ],
        }) +
        '\n```',
      digest,
    );
    expect(r).toEqual({
      kind: 'news',
      stories: [
        {
          title: 'Big news',
          paragraphs: ['One link here.', 'Two'],
          url: 'https://a.example/1',
          imageUrl: 'https://img.example/a.jpg',
        },
        { title: 'Bad ids', paragraphs: ['Hi'], url: null, imageUrl: null },
      ],
    });
  });

  it('caps the stories and rejects answers that are not the JSON asked for', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      title: `T${i}`,
      text: 'x',
      link: null,
      image: null,
    }));
    const r = parseReading(
      JSON.stringify({ kind: 'news', stories: many }),
      digest,
    );
    expect(r?.kind === 'news' && r.stories.length).toBe(MAX_STORIES);
    expect(parseReading('{"kind":"other"}', digest)).toEqual({ kind: 'other' });
    expect(parseReading('no json', digest)).toBeNull();
    expect(parseReading('{"kind":"maybe"}', digest)).toBeNull();
  });
});
