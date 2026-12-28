// The signed-in user's subscriptions for the groups and settings pages: loaded
// once, changed at once on screen (the same rules as the server), then saved.
// Signed out, every change asks to sign in instead.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { catalog } from '../../shared/reader/catalog';
import {
  applyPrefsOp,
  emptyPrefs,
  type Prefs,
  type PrefsOp,
} from '../../shared/reader/subscriptions';
import { signInAfterPaint } from './signIn';
import { useReaderApi, useUserId, type PrefsInfo, type ReaderApi } from './api';
import { createPrefsQueue } from './prefsQueue';
import {
  addedSites,
  announceAdded,
  announcePrefs,
  announceDropped,
  droppedSites,
} from './siteDrops';

export type UserSite = PrefsInfo['userSites'][number];
export type FailingSite = PrefsInfo['failing'][number];

export interface PrefsModel {
  signedIn: boolean;
  /** False until the signed-in user's prefs arrive. */
  loaded: boolean;
  prefs: Prefs;
  userSites: UserSite[];
  failing: FailingSite[];
  /** A plain sentence when loading or saving failed. */
  error: string | null;
  /** Apply and save (signed in), or ask to sign in. Resolves once saved. */
  change: (ops: PrefsOp[]) => Promise<boolean>;
  reload: () => void;
  signIn: () => void;
}

/**
 * Pass `from` where the hook runs outside the app's context (a popup layer
 * renders outside AppProvider): the api and user id captured by the opener.
 */
export function usePrefs(
  from?: {
    api: ReaderApi;
    userId: string | null;
  },
  initial?: PrefsInfo,
): PrefsModel {
  const ownApi = useReaderApi();
  const ownUserId = useUserId();
  const api = from ? from.api : ownApi;
  const userId = from ? from.userId : ownUserId;
  const signedIn = userId !== null;
  const [info, setInfo] = useState<PrefsInfo | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const infoRef = useRef(info);
  infoRef.current = info;
  // One save in flight at a time (Ruling 87); later changes wait, merged.
  // Only the answer that leaves nothing in flight or waiting replaces what is
  // on screen, so a quick second tap is never shown undone.
  const queue = useMemo(
    () => createPrefsQueue((ops: PrefsOp[]) => api.prefsSet(ops)),
    [api],
  );

  // A new user starts empty; a reload keeps what is on screen until it lands.
  useEffect(() => {
    setInfo(initial ?? null);
  }, [userId, initial]);
  useEffect(() => {
    if (!userId || (initial && nonce === 0)) return;
    let live = true;
    api.prefsGet().then(
      (r) => {
        if (live) setInfo(r);
      },
      (err: unknown) => {
        console.error('[reader] loading prefs failed', err);
        if (live) setError('Your groups did not load. Try again.');
      },
    );
    return () => {
      live = false;
    };
  }, [api, userId, nonce, initial]);

  const signIn = useCallback(() => {
    signInAfterPaint();
  }, []);

  const reload = useCallback(() => {
    setError(null);
    setNonce((n) => n + 1);
  }, []);

  const change = useCallback(
    async (ops: PrefsOp[]): Promise<boolean> => {
      if (!signedIn) {
        signIn();
        return false;
      }
      setError(null);
      if (infoRef.current) {
        const before = infoRef.current.prefs;
        const after = ops.reduce(
          (p, op) => applyPrefsOp(p, op, catalog.groupById),
          before,
        );
        infoRef.current = { ...infoRef.current, prefs: after };
        setInfo(infoRef.current);
        // The open story list drops the sites turned off, now.
        announceDropped(droppedSites(before, after));
        announceAdded(addedSites(before, after));
        announcePrefs(after);
      }
      try {
        const r = await queue.submit(ops);
        if (!queue.busy())
          setInfo((cur) => (cur ? { ...cur, prefs: r.prefs } : cur));
        return true;
      } catch (err) {
        console.error('[reader] saving prefs failed', err);
        setError('That change was not saved. Try again.');
        reload();
        return false;
      }
    },
    [queue, signedIn, signIn, reload],
  );

  return {
    signedIn,
    loaded: !signedIn || info !== null,
    prefs: info?.prefs ?? emptyPrefs(),
    userSites: info?.userSites ?? [],
    failing: info?.failing ?? [],
    error,
    change,
    reload,
    signIn,
  };
}
