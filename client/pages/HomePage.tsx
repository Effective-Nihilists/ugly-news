import React, { useEffect } from 'react';
import { DesktopPager } from '../reader/DesktopPager';
import { useReaderApi, useUserId } from '../reader/api';
import { PhonePager } from '../reader/PhonePager';
import { installTheme } from '../reader/theme';
import { useWide } from '../reader/useWide';
import { useRouter } from '../router';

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
  const wide = useWide();
  return wide ? <DesktopPager /> : <PhonePager />;
}
