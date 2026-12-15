// The computer layout starts at 900 px wide; under that it is the phone's.
import { useSyncExternalStore } from 'react';

const WIDE_QUERY = '(min-width: 900px)';

function subscribeWide(onChange: () => void): () => void {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

const isWide = (): boolean => window.matchMedia(WIDE_QUERY).matches;

/** True at 900 px and up; changes only when the width crosses it. */
export function useWide(): boolean {
  return useSyncExternalStore(subscribeWide, isWide);
}
