import { describe, expect, it } from 'vitest';
import { storyLayout } from '../../../shared/reader/layout';

describe('storyLayout', () => {
  it('storyLayout: xkcd is comic, a picture with 40 words is visual, a 600-word piece is news', () => {
    expect(storyLayout({ comic: true, hasImage: true, words: 12 })).toBe(
      'comic',
    );
    expect(storyLayout({ comic: false, hasImage: true, words: 40 })).toBe(
      'visual',
    );
    expect(storyLayout({ comic: false, hasImage: true, words: 600 })).toBe(
      'news',
    );
  });

  it('a comic site with no picture and a short picture-less post are news', () => {
    expect(storyLayout({ comic: true, hasImage: false, words: 10 })).toBe(
      'news',
    );
    expect(storyLayout({ comic: false, hasImage: false, words: 10 })).toBe(
      'news',
    );
    expect(storyLayout({ comic: false, hasImage: true, words: 80 })).toBe(
      'news',
    );
  });
});
