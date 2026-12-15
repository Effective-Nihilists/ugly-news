// A story's site name, as a link to a small popup that turns the site off or
// back on (feedback 2026-12-15: "I need some way to opt-out of content from
// this source"). The same choice as striking a site out on the groups page.
import React from 'react';
import { Pressable } from 'ugly-app/client';
import { catalog } from '../../shared/reader/catalog';
import { activeSiteIds } from '../../shared/reader/subscriptions';
import { useRouter } from '../router';
import { useReaderApi, useUserId, type ReaderApi } from './api';
import { color } from './theme';
import { usePrefs } from './usePrefs';

/** Who the popup acts for: captured inside the app tree by whoever opens it. */
export interface SiteAccount {
  api: ReaderApi;
  userId: string | null;
}

function SitePopup({
  siteId,
  siteName,
  onClose,
  onGroups,
  api,
  userId,
}: {
  siteId: string;
  siteName: string;
  onClose: () => void;
  onGroups: () => void;
  /** Captured by the opener: popups render outside the app's context. */
  api: ReaderApi;
  userId: string | null;
}): React.ReactElement {
  const m = usePrefs({ api, userId });
  const on = activeSiteIds(m.prefs, catalog.groupById).has(siteId);
  const button: React.CSSProperties = {
    minHeight: 48,
    borderRadius: 24,
    border: 0,
    padding: '0 22px',
    font: 'inherit',
    fontWeight: 800,
    fontSize: 17,
  };
  return (
    <div
      data-id="site-popup"
      role="dialog"
      aria-label={siteName}
      style={{
        width: 'min(420px, calc(100vw - 32px))',
        boxSizing: 'border-box',
        borderRadius: 18,
        padding: 24,
        background: color('page'),
        color: color('text'),
        fontFamily: 'var(--reader-sans)',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      <h2 style={{ margin: 0, fontSize: 28, fontWeight: 800, lineHeight: 1.1 }}>
        {siteName}
      </h2>
      {!m.signedIn ? (
        <>
          <p style={{ margin: 0, color: color('muted') }}>
            Sign in to choose which sites you see.
          </p>
          <Pressable
            as="button"
            data-id="site-popup-sign-in"
            onPress={m.signIn}
            style={{
              ...button,
              background: color('on'),
              color: color('onInk'),
            }}
          >
            Sign in
          </Pressable>
        </>
      ) : !m.loaded ? (
        <p style={{ margin: 0, color: color('muted') }}>
          {m.error ?? 'Loading your sites.'}
        </p>
      ) : (
        <>
          <p style={{ margin: 0, color: color('muted') }}>
            {on
              ? `You see stories from ${siteName} because of the groups you follow.`
              : `New stories from ${siteName} will not show up. Stories already in this list stay until you go back to the start.`}
          </p>
          <Pressable
            as="button"
            data-id="site-popup-toggle"
            aria-pressed={!on}
            onPress={() => {
              void m.change([{ op: on ? 'siteOff' : 'siteOn', siteId }]);
            }}
            style={{
              ...button,
              background: on ? color('text') : color('on'),
              color: on ? color('page') : color('onInk'),
            }}
          >
            {on ? `Stop showing ${siteName}` : `Show ${siteName} again`}
          </Pressable>
        </>
      )}
      <div
        style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}
      >
        <Pressable
          as="button"
          data-id="site-popup-groups"
          onPress={onGroups}
          style={{
            border: 0,
            padding: '8px 0',
            background: 'none',
            color: 'inherit',
            font: 'inherit',
            textDecoration: 'underline',
          }}
        >
          All groups and sites
        </Pressable>
        <Pressable
          as="button"
          data-id="site-popup-close"
          onPress={onClose}
          style={{
            border: 0,
            padding: '8px 0',
            background: 'none',
            color: 'inherit',
            font: 'inherit',
            fontWeight: 800,
          }}
        >
          Close
        </Pressable>
      </div>
    </div>
  );
}

/** The site name in a story's byline; pressing it opens the site popup. */
export function SiteName({
  storyId,
  siteId,
  siteName,
  account,
}: {
  storyId: string;
  siteId: string;
  siteName: string;
  /** Required inside another popup, which has no app context of its own. */
  account?: SiteAccount;
}): React.ReactElement {
  const router = useRouter();
  const ownApi = useReaderApi();
  const ownUserId = useUserId();
  const api = account ? account.api : ownApi;
  const userId = account ? account.userId : ownUserId;
  const open = () => {
    const handle = router.openPopup(
      <SitePopup
        api={api}
        userId={userId}
        siteId={siteId}
        siteName={siteName}
        onClose={() => {
          handle.hide();
        }}
        onGroups={() => {
          handle.hide();
          router.push('groups', {});
        }}
      />,
      { mode: 'transient' },
    );
  };
  return (
    <Pressable
      as="button"
      data-id={`site-name-${storyId}`}
      onPress={open}
      style={{
        display: 'inline',
        border: 0,
        padding: 0,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        fontWeight: 700,
        textDecoration: 'underline',
        textUnderlineOffset: 3,
        cursor: 'pointer',
      }}
    >
      {siteName}
    </Pressable>
  );
}
