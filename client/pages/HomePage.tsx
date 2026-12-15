import React, { useEffect, useSyncExternalStore } from 'react';
import { DesktopPager } from '../reader/DesktopPager';
import { PhonePager } from '../reader/PhonePager';
import { installTheme } from '../reader/theme';

/** At this width and above the reader uses the computer layout. */
const WIDE_QUERY = '(min-width: 900px)';

function subscribeWide(onChange: () => void): () => void {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', onChange);
  return () => {
    mq.removeEventListener('change', onChange);
  };
}

const isWide = (): boolean => window.matchMedia(WIDE_QUERY).matches;

// The reader: the phone's swipe pager under 900 px, the computer's page pager
// at 900 px and up. Only crossing 900 px switches (and remounts) the reader;
// a resize on the same side changes nothing here.
export default function HomePage(): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  const wide = useSyncExternalStore(subscribeWide, isWide);
  return wide ? <DesktopPager /> : <PhonePager />;
}
