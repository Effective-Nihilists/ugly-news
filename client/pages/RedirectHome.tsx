import React from 'react';
import { useRouter } from '../router';

// Old product URLs (article, story, podcast, ...) land here and are replaced
// with the home route, so bookmarks never hit a dead page.
export default function RedirectHome(): React.ReactElement | null {
  const router = useRouter();
  React.useEffect(() => {
    router.replace('', {});
  }, [router]);
  return null;
}
