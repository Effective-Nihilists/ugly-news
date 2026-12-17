// The computer layout starts at 900 px wide; under that it is the phone's.
// A phone turned on its side is wider than 900 px but stays a phone: the
// switch remounts the reader, and the reader lost their place on every turn
// (feedback 2026-12-17, "I lost my place when phone rotated"). So a touch
// screen needs some height too before it gets the computer's pages; a mouse
// at any height keeps them.
import { useSyncExternalStore } from 'react';

export const WIDE_QUERY =
  '(min-width: 900px) and (min-height: 600px), (min-width: 900px) and (hover: hover) and (pointer: fine)';

function subscribeWide(onChange: () => void): () => void {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

const isWide = (): boolean => window.matchMedia(WIDE_QUERY).matches;

/** True for the computer layout; changes only when the query flips. */
export function useWide(): boolean {
  return useSyncExternalStore(subscribeWide, isWide);
}
