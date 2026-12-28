import React, { useLayoutEffect } from 'react';
import { useSafeAreaInsets } from 'ugly-app/client';
import { PhoneTabs } from '../reader/PhoneTabs';
import { useNewsletters } from '../reader/newsletters';
import { ReaderPager } from '../reader/ReaderPager';
import { installTheme } from '../reader/theme';
import { useWide } from '../reader/useWide';

// The reader: the phone's swipe pager under 900 px, the computer's page pager
// at 900 px and up. Only crossing 900 px switches (and remounts) the reader;
// a resize on the same side changes nothing here.
export default function HomePage(): React.ReactElement {
  useNewsletters(); // the newsletters' names, for site lookups
  useLayoutEffect(() => {
    installTheme();
  }, []);
  const insets = useSafeAreaInsets();
  const wide = useWide();
  // Studio can supply native insets before the webview updates its CSS.
  // Keep the browser's env() values when there is no native inset.
  const style: React.CSSProperties = { height: '100%' };
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    if (insets[side] > 0)
      Object.assign(style, {
        [`--safe-area-inset-${side}`]: `${insets[side]}px`,
      });
  }
  return <div style={style}>{wide ? <ReaderPager /> : <PhoneTabs />}</div>;
}
