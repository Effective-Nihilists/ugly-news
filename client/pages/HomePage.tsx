import React, { useEffect, useRef, useState } from 'react';
import { useReaderApi, useUserId } from '../reader/api';
import { PhoneTabs } from '../reader/PhoneTabs';
import { useNewsletters } from '../reader/newsletters';
import { ReaderPager } from '../reader/ReaderPager';
import { color, installTheme } from '../reader/theme';
import { useWide } from '../reader/useWide';
import { useRouter } from '../router';

/**
 * Where a signed-in user starts: 'reader', or 'groups' for one who has not
 * picked groups yet. 'unknown' while their prefs load, so the reader never
 * paints and then changes into the groups page. Signed out: 'reader' at once.
 * The redirect happens once: router state changes re-render this page while
 * the groups page loads, and must not fetch and redirect again.
 */
function useStart(): 'unknown' | 'reader' | 'groups' {
  const api = useReaderApi();
  const userId = useUserId();
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const [start, setStart] = useState<'unknown' | 'reader' | 'groups'>(
    userId ? 'unknown' : 'reader',
  );
  useEffect(() => {
    if (!userId) {
      setStart('reader');
      return;
    }
    let live = true;
    setStart('unknown');
    api.prefsGet().then(
      ({ prefs }) => {
        if (!live) return;
        if (prefs.onboarded) {
          setStart('reader');
          return;
        }
        setStart('groups');
        routerRef.current.replace('groups', {});
      },
      (err: unknown) => {
        // The reader has its own retry for a failed load.
        console.error('[reader] checking first sign-in failed', err);
        if (live) setStart('reader');
      },
    );
    return () => {
      live = false;
    };
  }, [api, userId]);
  return start;
}

// The reader: the phone's swipe pager under 900 px, the computer's page pager
// at 900 px and up. Only crossing 900 px switches (and remounts) the reader;
// a resize on the same side changes nothing here.
export default function HomePage(): React.ReactElement {
  useNewsletters(); // the newsletters' names, for site lookups
  useEffect(() => {
    installTheme();
  }, []);
  const start = useStart();
  const wide = useWide();
  if (start !== 'reader')
    return (
      <div aria-hidden style={{ height: '100%', background: color('bg') }} />
    );
  // Keyed, so crossing the width starts the other reader fresh (its pages
  // pack differently, so the page index would point somewhere else).
  // A phone gets the tab bar (Feed, Follow, Saved, Settings).
  return wide ? <ReaderPager key="wide" /> : <PhoneTabs key="phone" />;
}
