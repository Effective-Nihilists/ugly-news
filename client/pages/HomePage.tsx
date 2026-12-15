import React, { useEffect, useSyncExternalStore } from 'react';
import { DesktopPager } from '../reader/DesktopPager';
import { useReaderApi, useUserId } from '../reader/api';
import { PhonePager } from '../reader/PhonePager';
import { installTheme } from '../reader/theme';
import { useRouter } from '../router';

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

/** A signed-in user who has not picked groups yet starts on the groups page. */
function useFirstSignIn(): void {
  const api = useReaderApi();
  const userId = useUserId();
  const router = useRouter();
  useEffect(() => {
    if (!userId) return;
    let live = true;
    api.prefsGet().then(
      ({ prefs }) => {
        if (live && !prefs.onboarded) router.replace('groups', {});
      },
      (err: unknown) => {
        console.error('[reader] checking first sign-in failed', err);
      },
    );
    return () => {
      live = false;
    };
  }, [api, userId, router]);
}

// The reader: the phone's swipe pager under 900 px, the computer's page pager
// at 900 px and up. Only crossing 900 px switches (and remounts) the reader;
// a resize on the same side changes nothing here.
export default function HomePage(): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  useFirstSignIn();
  const wide = useSyncExternalStore(subscribeWide, isWide);
  return wide ? <DesktopPager /> : <PhonePager />;
}
