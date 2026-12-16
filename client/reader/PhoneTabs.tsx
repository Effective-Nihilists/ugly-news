// The phone reader as four tabs over a docked tab bar (owner, 2026-12-16):
// Feed is the swipe reader, Follow the groups and sites, Saved the saved
// stories, Settings the rest. The reader stays mounted under the other tabs,
// so coming back to Feed finds the same page. The other tabs mount when
// opened, so each shows fresh prefs and saved stories.
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { PhoneTabBar, type PhoneTab } from './PhoneTabBar';
import { ReaderPager, type ReaderHandle } from './ReaderPager';
import { onSitesAdded } from './siteDrops';
import { color } from './theme';

const GroupsPage = React.lazy(() => import('../pages/GroupsPage'));
const SettingsPage = React.lazy(() => import('../pages/SettingsPage'));

// The tab bar pads itself clear of the home indicator, so the screens above
// it have no bottom inset of their own. (Popups render outside and keep it.)
const ABOVE_BAR = {
  position: 'relative',
  minHeight: 0,
  overflow: 'hidden',
  '--safe-area-inset-bottom': '0px',
} as React.CSSProperties;

export function PhoneTabs(): React.ReactElement {
  const [tab, setTab] = useState<PhoneTab>('feed');
  const [unread, setUnread] = useState<number | null>(null);
  const reader = useRef<ReaderHandle | null>(null);
  // A group followed or a site added while away: the feed starts over.
  const stale = useRef(false);
  useEffect(
    () =>
      onSitesAdded(() => {
        stale.current = true;
      }),
    [],
  );

  const select = useCallback(
    (next: PhoneTab) => {
      if (next === 'feed') {
        if (tab === 'feed') {
          // Feed again: its filters, as the menu button opened them.
          reader.current?.openMenu();
        } else if (stale.current) {
          stale.current = false;
          reader.current?.goHome();
        }
      }
      setTab(next);
    },
    [tab],
  );
  const goFeed = useCallback(() => {
    select('feed');
  }, [select]);
  const openGroups = useCallback(() => {
    setTab('follow');
  }, []);
  const openSettings = useCallback(() => {
    setTab('settings');
  }, []);

  const tabs = {
    active: tab === 'feed',
    handle: reader,
    onUnreadCount: setUnread,
    openGroups,
    openSettings,
  };

  return (
    <div
      data-reader-tabs={tab}
      style={{
        height: '100dvh',
        display: 'grid',
        gridTemplateRows: 'minmax(0, 1fr) auto',
        gridTemplateColumns: 'minmax(0, 1fr)',
        background: color('page'),
      }}
    >
      <div style={ABOVE_BAR}>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            visibility: tab === 'feed' ? 'visible' : 'hidden',
          }}
          aria-hidden={tab === 'feed' ? undefined : true}
        >
          <ReaderPager phone tabs={tabs} />
        </div>
        {tab !== 'feed' && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <Suspense
              fallback={
                <div style={{ height: '100%', background: color('page') }} />
              }
            >
              {tab === 'follow' ? (
                <GroupsPage tabbed={{ goFeed }} />
              ) : (
                <SettingsPage key={tab} tabbed={{ show: tab }} />
              )}
            </Suspense>
          </div>
        )}
      </div>
      <PhoneTabBar
        active={tab}
        onSelect={select}
        badges={{ feed: unread }}
      />
    </div>
  );
}
