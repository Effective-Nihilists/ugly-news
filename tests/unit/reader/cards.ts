import type { StoryCard } from '../../../shared/reader/types';

/** A story card for client tests; override only what the test is about. */
export function card(id: string, over: Partial<StoryCard> = {}): StoryCard {
  return {
    id,
    siteId: 'site',
    siteName: 'Site',
    title: `Story ${id}`,
    url: `https://example.com/${id}`,
    author: null,
    publishedAt: 1_700_000_000_000,
    snippet: '',
    image: null,
    imageState: 'none',
    layout: 'news',
    read: false,
    saved: false,
    others: [],
    ...over,
  };
}

export function comic(id: string, w: number, h: number): StoryCard {
  return card(id, {
    layout: 'comic',
    image: { src: `https://img/${id}.webp`, w, h },
    imageState: 'ready',
  });
}

export function visual(id: string): StoryCard {
  return card(id, {
    layout: 'visual',
    image: { src: `https://img/${id}.webp`, w: 1200, h: 800 },
    imageState: 'ready',
  });
}
