// Crossing the 900 px line swaps the phone reader for the computer's (or back)
// and remounts it. An iPad does that on every turn, and the reader used to
// start over on the landing page with a fresh list (feedback 2026-12-17).
//
// The mounted reader registers how to read its list and place. React renders
// the arriving reader while the leaving one is still mounted, so the arriving
// one reads the other layout's registration as it first renders: same filter,
// groups and stories, open on the page holding the story that was on screen.
// No event has to fire first (the app can re-render on the resize before the
// width query's change event arrives). Tab-local: one reader is mounted at a
// time, so this is not per-user server state.
import type { StoriesState } from './storiesState';
import type { StoryFilter } from './useStories';

export interface ReaderHandoff {
  filter: StoryFilter;
  selected: string[];
  /** The story list as it was, marks and all. */
  stories: StoriesState;
  /** The first story on the page that was showing; null on the landing page. */
  anchorId: string | null;
  /** The story open in the reader view, if any. */
  openId: string | null;
}

interface MountedReader {
  phone: boolean;
  read: () => ReaderHandoff;
}

let mounted: MountedReader | null = null;

/** Registers the mounted reader; returns the unregister for its cleanup. */
export function registerReader(reader: MountedReader): () => void {
  mounted = reader;
  return () => {
    if (mounted === reader) mounted = null;
  };
}

/**
 * The list and place of the OTHER layout's reader, still mounted while this
 * one first renders; null for an ordinary mount. Pure: safe to call in render.
 */
export function handoffFromOtherLayout(phone: boolean): ReaderHandoff | null {
  if (!mounted || mounted.phone === phone) return null;
  return mounted.read();
}

/** The stories' list key without its rebuild generation (`filter|groups`). */
export function baseKey(key: string): string {
  const hash = key.lastIndexOf('#');
  return hash < 0 ? key : key.slice(0, hash);
}
