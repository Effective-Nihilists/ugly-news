// Groups and sites: every group with its sites, follow or unfollow a group,
// turn any site on or off, and add a site by its address. On first sign-in it
// opens with nothing chosen and a "Start reading" button. Browsable signed out;
// every change asks to sign in then.
import React, { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Button,
  Overlay,
  PageLayout,
  useSafeAreaInsets,
  Pressable,
  ScrollView,
} from 'ugly-app/client';
import { catalog, type CatalogGroup } from '../../shared/reader/catalog';
import { activeSiteIds, type PrefsOp } from '../../shared/reader/subscriptions';
import type { PrefsInfo } from '../reader/api';
import { AddSite } from '../reader/AddSite';
import { color, installTheme } from '../reader/theme';
import { useNewsletters } from '../reader/newsletters';
import { usePrefs, type UserSite } from '../reader/usePrefs';
import { useWide } from '../reader/useWide';
import { useRouter } from '../router';

const SIDE = 'clamp(16px, 4vw, 48px)';

interface SiteChip {
  id: string;
  name: string;
}

/** How a site reads: on (highlighted), turned off in a followed group, or plain. */
type SiteLook = 'on' | 'off' | 'plain';

function SiteToggle({
  dataId,
  site,
  look,
  onToggle,
}: {
  dataId: string;
  site: SiteChip;
  look: SiteLook;
  onToggle: (siteId: string, on: boolean) => void;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={dataId}
      aria-pressed={look === 'on'}
      onPress={() => {
        onToggle(site.id, look !== 'on');
      }}
      style={{
        minHeight: 32,
        padding: 0,
        border: 0,
        background: 'none',
        font: 'inherit',
        fontSize: 15,
        textAlign: 'start',
        color:
          look === 'on'
            ? color('onInk')
            : look === 'off'
              ? color('muted')
              : color('text'),
        textDecoration: look === 'off' ? 'line-through' : 'none',
      }}
    >
      <span
        style={{
          background: look === 'on' ? color('on') : 'transparent',
          padding: '1px 4px',
          margin: '0 -4px',
          borderRadius: 4,
        }}
      >
        {site.name}
      </span>
    </Pressable>
  );
}

const GroupBlock = memo(function GroupBlock({
  id,
  name,
  sites,
  followed,
  activeKey,
  offKey,
  onFollow,
  onSite,
}: {
  id: string;
  name: string;
  sites: SiteChip[];
  /** Null for My sites, which has no follow button. */
  followed: boolean | null;
  /** The ids of this group's active sites, joined: keeps the memo cheap. */
  activeKey: string;
  /** The ids of this group's sites turned off (off everywhere), joined. */
  offKey: string;
  onFollow: (groupId: string, follow: boolean) => void;
  onSite: (siteId: string, on: boolean) => void;
}): React.ReactElement {
  const active = new Set(activeKey.split('|'));
  const off = new Set(offKey.split('|'));
  return (
    <div
      data-group={id}
      style={{
        breakInside: 'avoid',
        borderTop: `2px solid ${color('text')}`,
        padding: '10px 0 24px',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 4,
          minHeight: 44,
        }}
      >
        <h3
          style={{ margin: 0, fontSize: 19, fontWeight: 700, lineHeight: 1.2 }}
        >
          {name}{' '}
          <span style={{ fontWeight: 400, color: color('muted') }}>
            {sites.length}
          </span>
        </h3>
        {followed !== null && (
          <Pressable
            as="button"
            data-id={`follow-${id}`}
            aria-pressed={followed}
            aria-label={`${followed ? 'Unfollow' : 'Follow'} ${name}`}
            onPress={() => {
              onFollow(id, !followed);
            }}
            style={{
              flex: 'none',
              minWidth: 92,
              minHeight: 44,
              borderRadius: 10,
              border: 0,
              font: 'inherit',
              fontSize: 14,
              fontWeight: 700,
              textAlign: 'center',
              background: followed ? color('bg') : 'transparent',
              color: followed ? color('ink') : color('text'),
              boxShadow: `inset 0 0 0 2px ${followed ? color('bg') : color('text')}`,
            }}
          >
            {followed ? 'Following' : 'Follow'}
          </Pressable>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0 14px' }}>
        {sites.map((s) => {
          const on = active.has(s.id);
          // Off belongs to the site, so it shows struck through in every
          // group, followed or not.
          const look: SiteLook = on
            ? 'on'
            : followed || off.has(s.id)
              ? 'off'
              : 'plain';
          return (
            <SiteToggle
              key={s.id}
              dataId={`site-${id}-${s.id}`}
              site={s}
              look={look}
              onToggle={onSite}
            />
          );
        })}
      </div>
    </div>
  );
});

/** Each group's sites, read again when newsletters are registered. */
function groupSites(): Map<string, SiteChip[]> {
  return new Map<string, SiteChip[]>(
    catalog.groups.map((g: CatalogGroup) => [
      g.id,
      g.siteIds.map((id) => ({
        id,
        name: catalog.siteById.get(id)?.name ?? id,
      })),
    ]),
  );
}

/** The big yellow button that ends the first sign-in. */
function StartReading({
  'data-id': dataId,
  onPress,
}: {
  'data-id': string;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Button
      data-id={dataId}
      onClick={onPress}
      style={{
        minHeight: 58,
        padding: '0 34px',
        borderRadius: 29,
        background: color('on'),
        color: color('onInk'),
        fontFamily: 'inherit',
        fontSize: 18,
        fontWeight: 800,
      }}
    >
      Start reading
    </Button>
  );
}

function BackHome({
  'data-id': dataId,
  onPress,
}: {
  'data-id': string;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={dataId}
      onPress={onPress}
      style={{
        minHeight: 44,
        padding: 0,
        border: 0,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        fontSize: 16,
        fontWeight: 700,
        textDecoration: 'underline',
        textUnderlineOffset: 3,
      }}
    >
      Back to reading
    </Pressable>
  );
}

export default function GroupsPage({
  tabbed,
  picker,
}: {
  picker?: { initial: PrefsInfo; finish: () => void };
  /**
   * Shown as the phone's Follow tab, above the tab bar: no "Back to reading"
   * (the Feed tab is there), and leaving goes to the Feed tab.
   */
  tabbed?: { goFeed: () => void };
} = {}): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  const router = useRouter();
  const m = usePrefs(undefined, picker?.initial);
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const { prefs, change } = m;
  const newsletters = useNewsletters();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read again per newsletter version
  const GROUP_SITES = useMemo(() => groupSites(), [newsletters]);
  const ALL_SITES = catalog.sites.length;
  // Groups on show: an empty one (Newsletters, before its first) is hidden.
  const ALL_GROUPS = catalog.groups.filter((g) => g.siteIds.length > 0).length;

  const active = useMemo(
    () => activeSiteIds(prefs, catalog.groupById),
    [prefs],
  );
  const following = useMemo(
    () => new Set(prefs.groups.filter((g) => catalog.groupById.has(g))),
    [prefs.groups],
  );
  const builtInOn = useMemo(
    () => [...active].filter((id) => catalog.siteById.has(id)).length,
    [active],
  );

  // Stable handlers, so a toggle re-renders only the groups it touches.
  const changeRef = useRef(change);
  changeRef.current = change;
  const onFollow = useCallback((groupId: string, follow: boolean) => {
    const op: PrefsOp = {
      op: follow ? 'subscribe' : 'unsubscribe',
      groupId,
    };
    void changeRef.current([op]);
  }, []);
  const onSite = useCallback((siteId: string, on: boolean) => {
    void changeRef.current([{ op: on ? 'siteOn' : 'siteOff', siteId }]);
  }, []);

  const goFeed = picker?.finish ?? tabbed?.goFeed;
  const goHome = useCallback(() => {
    if (goFeed) goFeed();
    else router.replace('', {});
  }, [router, goFeed]);
  const startReading = useCallback(() => {
    void change([{ op: 'onboarded' }]).then((ok) => {
      if (ok) goHome();
    });
  }, [change, goHome]);

  // Keep Start reading visible until the onboarding save succeeds.
  const firstRun = !!picker || (m.signedIn && m.loaded && !prefs.onboarded);
  const mySites: SiteChip[] = m.userSites.map((s: UserSite) => ({
    id: s.id,
    name: s.name,
  }));
  const siteOff = useMemo(() => new Set(prefs.siteOff), [prefs.siteOff]);
  const keyOf = (ids: SiteChip[], set: Set<string>): string =>
    ids
      .filter((s) => set.has(s.id))
      .map((s) => s.id)
      .join('|');

  const content = (
    <PageLayout
      safeArea={picker ? 'none' : 'auto'}
      // PageLayout keeps the sides, the home indicator and the keyboard clear.
      // The top inset is a cobalt strip of our own, matching the header (its
      // padding would also push the page 1 inset past the screen).
      style={{
        paddingTop: 0,
        background: color('page'),
        ...(tabbed || picker ? { height: '100%' } : {}),
      }}
    >
      <div
        aria-hidden="true"
        // A cobalt status-bar band by design: it matches the header, and the
        // page scrolls under it.
        data-safe-area-ok="cobalt status-bar band; the page scrolls under it"
        style={{
          flex: 'none',
          height: picker ? 0 : 'var(--safe-area-inset-top)',
          background: color('bg'),
        }}
      />
      <ScrollView data-id="groups-scroll" hideScrollIndicator>
        <div
          style={{
            color: color('text'),
            fontFamily: 'var(--reader-sans)',
            fontSize: 16,
            lineHeight: 1.4,
          }}
        >
          <header
            style={{
              background: color('bg'),
              color: color('ink'),
              padding: `20px ${SIDE} 30px`,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                minHeight: 44,
              }}
            >
              <p style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
                Ugly News
              </p>
              {m.loaded && !firstRun && !tabbed && (
                <BackHome data-id="groups-back-home" onPress={goHome} />
              )}
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '20px 48px',
                alignItems: 'flex-end',
                justifyContent: 'space-between',
              }}
            >
              <h1
                style={{
                  margin: 0,
                  fontSize: 'clamp(34px, 5vw, 56px)',
                  fontWeight: 800,
                  letterSpacing: -1.5,
                  lineHeight: 1,
                }}
              >
                Pick your groups
              </h1>
              <p
                data-id="groups-summary"
                style={{ margin: 0, fontSize: 18, maxWidth: '30em' }}
              >
                {m.signedIn
                  ? `Following ${following.size} of ${ALL_GROUPS} groups and ${builtInOn} of ${ALL_SITES} sites. `
                  : `${ALL_GROUPS} groups and ${ALL_SITES} sites. `}
                Follow a group to get all its sites, then{' '}
                {wide ? 'click' : 'tap'} any site to turn it off.
              </p>
            </div>
            {!m.signedIn && (
              <div>
                <Button
                  data-id="groups-sign-in"
                  onClick={m.signIn}
                  style={{
                    minHeight: 50,
                    padding: '0 26px',
                    borderRadius: 25,
                    background: color('on'),
                    color: color('onInk'),
                    fontFamily: 'inherit',
                    fontWeight: 800,
                  }}
                >
                  Sign in to follow groups
                </Button>
              </div>
            )}
            {firstRun && (
              <div>
                <StartReading
                  data-id="groups-start-reading"
                  onPress={startReading}
                />
              </div>
            )}
            {m.error && (
              <p role="alert" style={{ margin: 0, fontWeight: 700 }}>
                {m.error}
              </p>
            )}
          </header>

          {!m.loaded ? (
            <div
              style={{
                padding: `34px ${SIDE}`,
                background: color('page'),
                minHeight: '60vh',
              }}
            >
              {m.error ? (
                <Button
                  data-id="groups-retry"
                  onClick={m.reload}
                  style={{
                    minHeight: 50,
                    padding: '0 26px',
                    borderRadius: 25,
                    background: color('bg'),
                    color: color('ink'),
                    fontFamily: 'inherit',
                    fontWeight: 800,
                  }}
                >
                  Try again
                </Button>
              ) : (
                <p style={{ margin: 0 }}>Loading your groups.</p>
              )}
            </div>
          ) : (
            <div style={{ background: color('page') }}>
              <section style={{ padding: `34px ${SIDE} 6px` }}>
                <h2 style={sectionTitle}>My sites</h2>
                <div style={columns}>
                  {mySites.length > 0 && (
                    <GroupBlock
                      id="my-sites"
                      name="My sites"
                      sites={mySites}
                      followed={null}
                      activeKey={keyOf(mySites, active)}
                      offKey={keyOf(mySites, siteOff)}
                      onFollow={onFollow}
                      onSite={onSite}
                    />
                  )}
                  <AddSite
                    signedIn={m.signedIn}
                    onSignIn={m.signIn}
                    onAdded={m.reload}
                  />
                </div>
              </section>
              {catalog.sections.map((sec) => (
                <section key={sec.name} style={{ padding: `34px ${SIDE} 6px` }}>
                  <h2 style={sectionTitle}>{sec.name}</h2>
                  <div style={columns}>
                    {sec.groupIds.map((gid) => {
                      const g = catalog.groupById.get(gid);
                      const sites = GROUP_SITES.get(gid);
                      // Newsletters stays hidden until its first one arrives.
                      if (!g || !sites?.length) return null;
                      return (
                        <GroupBlock
                          key={gid}
                          id={gid}
                          name={g.name}
                          sites={sites}
                          followed={following.has(gid)}
                          activeKey={keyOf(sites, active)}
                          offKey={keyOf(sites, siteOff)}
                          onFollow={onFollow}
                          onSite={onSite}
                        />
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {m.loaded && (
            <footer
              style={{
                background: color('page'),
                color: color('text'),
                borderTop: `2px solid ${color('text')}`,
                margin: `30px ${SIDE} 0`,
                padding: '24px 0 30px',
                fontSize: 18,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 18,
              }}
            >
              <p style={{ margin: 0 }}>
                Can&apos;t find a site? Add it by its address under My sites, at
                the top.
              </p>
              {firstRun ? (
                <StartReading
                  data-id="groups-start-reading-end"
                  onPress={startReading}
                />
              ) : (
                !tabbed && (
                  <BackHome data-id="groups-back-home-end" onPress={goHome} />
                )
              )}
            </footer>
          )}
        </div>
      </ScrollView>
    </PageLayout>
  );
  if (!picker) return content;
  // Centre within the usable area, including when the keyboard opens.
  const x = Math.max(insets.left, insets.right);
  const y = insets.top + insets.bottom;
  return (
    <Overlay
      open
      modal
      layer="modal"
      anchor={{ kind: 'viewport' }}
      role="dialog"
      aria-label="Pick your groups"
      data-id="groups-picker"
      dismissOn={{ outside: true, escape: true }}
      onDismiss={startReading}
      reposition="follow"
    >
      <div
        style={{
          width: `min(1080px, calc(100vw - ${2 * x + 32}px))`,
          height: `min(86dvh, calc(100dvh - ${y + 32}px))`,
          transform: `translateY(${(insets.top - insets.bottom) / 2}px)`,
          borderRadius: 18,
          overflow: 'hidden',
        }}
      >
        {content}
      </div>
    </Overlay>
  );
}

const sectionTitle: React.CSSProperties = {
  margin: '0 0 14px',
  fontSize: 30,
  fontWeight: 800,
  letterSpacing: -0.5,
  lineHeight: 1.1,
};

const columns: React.CSSProperties = {
  columns: '360px 3',
  columnGap: 36,
};
