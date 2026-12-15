// The signed-in user's subscriptions for the groups and settings pages: loaded
// once, changed at once on screen (the same rules as the server), then saved.
// Signed out, every change asks to sign in instead.
import { useCallback, useEffect, useRef, useState } from 'react';
import { startUglyBotLogin } from 'ugly-app/client';
import { catalog } from '../../shared/reader/catalog';
import {
  applyPrefsOp,
  emptyPrefs,
  type Prefs,
  type PrefsOp,
} from '../../shared/reader/subscriptions';
import { useReaderApi, useUserId, type PrefsInfo } from './api';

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

export function usePrefs(): PrefsModel {
  const api = useReaderApi();
  const userId = useUserId();
  const signedIn = userId !== null;
  const [info, setInfo] = useState<PrefsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  // Saves in flight: only the last answer replaces what is on screen.
  const pending = useRef(0);

  // A new user starts empty; a reload keeps what is on screen until it lands.
  useEffect(() => {
    setInfo(null);
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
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
  }, [api, userId, nonce]);

  const signIn = useCallback(() => {
    startUglyBotLogin();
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
      setInfo((cur) =>
        cur
          ? {
              ...cur,
              prefs: ops.reduce(
                (p, op) => applyPrefsOp(p, op, catalog.groupById),
                cur.prefs,
              ),
            }
          : cur,
      );
      pending.current += 1;
      try {
        const r = await api.prefsSet(ops);
        pending.current -= 1;
        if (pending.current === 0)
          setInfo((cur) => (cur ? { ...cur, prefs: r.prefs } : cur));
        return true;
      } catch (err) {
        pending.current -= 1;
        console.error('[reader] saving prefs failed', err);
        setError('That change was not saved. Try again.');
        reload();
        return false;
      }
    },
    [api, signedIn, signIn, reload],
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
