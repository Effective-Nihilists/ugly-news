// How a story is laid out in the list and the reader. Pure, shared with the
// client.

export type StoryLayout = 'comic' | 'visual' | 'news';

/** Under this many words, a story with a picture is mostly the picture. */
const VISUAL_MAX_WORDS = 80;

/**
 * A comic site's post with a picture is a comic; any other picture with under
 * 80 words of text is visual; everything else reads as news.
 */
export function storyLayout(s: {
  comic: boolean;
  hasImage: boolean;
  words: number;
}): StoryLayout {
  if (!s.hasImage) return 'news';
  if (s.comic) return 'comic';
  return s.words < VISUAL_MAX_WORDS ? 'visual' : 'news';
}
