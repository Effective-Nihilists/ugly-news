// The versions of one grouped story (the same event from several followed
// sites) as the reader view switches between them. Pure, so it tests without
// React. The list card is the group's earliest version; its `others` are the
// rest, oldest first.
import type { StoryCard, StoryFull } from '../../shared/reader/types';

/** One chip in the reader view's source row. */
export interface Version {
  id: string;
  siteName: string;
  title: string;
  publishedAt: number;
  snippet: string;
  read: boolean;
}

/** The card's own story first, then the other sites' versions. */
export function versionsOf(card: StoryCard): Version[] {
  return [
    {
      id: card.id,
      siteName: card.siteName,
      title: card.title,
      publishedAt: card.publishedAt,
      snippet: card.snippet,
      read: card.read,
    },
    ...card.others.map((o) => ({
      id: o.id,
      siteName: o.siteName,
      title: o.title,
      publishedAt: o.publishedAt,
      snippet: o.snippet,
      read: o.read,
    })),
  ];
}

/**
 * The card the reader view shows for another site's version: its full story
 * once loaded, until then what the group card knows of it. Read and saved
 * state follow the list (`lead.others`) and saves made from the reader view.
 * Null when the id is not a version of this card.
 */
export function versionCard(
  lead: StoryCard,
  id: string,
  full: StoryFull | undefined,
  saved: Record<string, boolean>,
): StoryCard | null {
  const other = lead.others.find((o) => o.id === id);
  if (!other) return null;
  const base: StoryCard = full
    ? {
        id: full.id,
        siteId: full.siteId,
        siteName: full.siteName,
        title: full.title,
        url: full.url,
        author: full.author,
        publishedAt: full.publishedAt,
        snippet: full.snippet,
        image: full.image,
        imageState: full.imageState,
        layout: full.layout,
        read: full.read,
        saved: full.saved,
        others: [],
      }
    : {
        id: other.id,
        siteId: other.siteId,
        siteName: other.siteName,
        title: other.title,
        url: other.url,
        author: null,
        publishedAt: other.publishedAt,
        snippet: other.snippet,
        image: null,
        imageState: 'none',
        layout: 'news',
        read: other.read,
        saved: false,
        others: [],
      };
  return {
    ...base,
    read: other.read,
    saved: saved[id] ?? base.saved,
  };
}
