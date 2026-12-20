// Settings: the user's own sites (turn off or remove), saved stories (open one
// in the reader view), and a note on any site that has failed for over a week,
// with the date of its last post.
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Button,
  PageLayout,
  Pressable,
  ScrollView,
  type PopupHandle,
} from 'ugly-app/client';
import { catalog } from '../../shared/reader/catalog';
import {
  activeSiteIds,
  BATCH_SIZES,
  DEFAULT_BATCH,
} from '../../shared/reader/subscriptions';
import type { StoryCard, StoryFull } from '../../shared/reader/types';
import { useReaderApi, useUserId } from '../reader/api';
import { createStore } from '../reader/MenuPopup';
import { announceRegroup } from '../reader/siteDrops';
import { ReaderOverlay, type OverlayModel } from '../reader/ReaderOverlay';
import { ageText } from '../reader/storyCard';
import { color, installTheme } from '../reader/theme';
import { useNewsletters } from '../reader/newsletters';
import { usePrefs } from '../reader/usePrefs';
import { useWide } from '../reader/useWide';
import { useRouter } from '../router';

const SIDE = 'clamp(16px, 4vw, 48px)';
const SAVED_PAGE = 30;

function day(at: number): string {
  return new Date(at).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

const smallButton: React.CSSProperties = {
  minHeight: 44,
  padding: '0 16px',
  borderRadius: 22,
  fontFamily: 'inherit',
  fontSize: 15,
  fontWeight: 700,
};

const textLink: React.CSSProperties = {
  minHeight: 44,
  padding: 0,
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  fontWeight: 700,
  textDecoration: 'underline',
  textUnderlineOffset: 3,
};

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section style={{ padding: `30px ${SIDE} 10px`, maxWidth: 900 }}>
      <h2
        style={{
          margin: '0 0 12px',
          fontSize: 28,
          fontWeight: 800,
          letterSpacing: -0.5,
          lineHeight: 1.1,
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

const row: React.CSSProperties = {
  borderTop: `1px solid ${color('line')}`,
  padding: '10px 0',
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  flexWrap: 'wrap',
};

/** A setting that is on or off: the title, a note under it, and a switch. */
function SwitchRow({
  dataId,
  on,
  title,
  note,
  onToggle,
}: {
  dataId: string;
  on: boolean;
  title: string;
  note: string;
  onToggle: () => void;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      aria-pressed={on}
      data-id={dataId}
      onPress={onToggle}
      style={{
        ...row,
        width: '100%',
        minHeight: 52,
        border: 0,
        borderTop: `1px solid ${color('line')}`,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        fontWeight: 700,
        textAlign: 'start',
        justifyContent: 'space-between',
        flexWrap: 'nowrap',
      }}
    >
      <span>
        {title}
        <span
          style={{
            display: 'block',
            fontWeight: 400,
            fontSize: 14,
            color: color('muted'),
          }}
        >
          {note}
        </span>
      </span>
      <span
        aria-hidden="true"
        style={{
          flex: 'none',
          width: 46,
          height: 28,
          borderRadius: 14,
          background: on ? color('bg') : color('line'),
          position: 'relative',
          transition: 'background 0.15s',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: on ? 21 : 3,
            width: 22,
            height: 22,
            borderRadius: 11,
            background: '#fff',
            transition: 'left 0.15s',
          }}
        />
      </span>
    </Pressable>
  );
}

/** Saved stories: newest saved first, a page at a time. */
function useSaved(signedIn: boolean): {
  list: StoryCard[];
  loading: boolean;
  more: boolean;
  error: boolean;
  loadMore: () => void;
  update: (id: string, patch: Partial<StoryCard>) => void;
} {
  const api = useReaderApi();
  const [list, setList] = useState<StoryCard[]>([]);
  const [cursor, setCursor] = useState<
    { publishedAt: number; id: string } | null | undefined
  >(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(
    (from: { publishedAt: number; id: string } | undefined) => {
      setLoading(true);
      setError(false);
      api
        .stories({
          filter: 'saved',
          groupIds: [],
          limit: SAVED_PAGE,
          ...(from ? { cursor: from } : {}),
        })
        .then(
          (page) => {
            setList((l) => (from ? [...l, ...page.stories] : page.stories));
            setCursor(page.nextCursor);
            setLoading(false);
          },
          (err: unknown) => {
            console.error('[reader] loading saved stories failed', err);
            setError(true);
            setLoading(false);
          },
        );
    },
    [api],
  );

  useEffect(() => {
    if (signedIn) load(undefined);
  }, [signedIn, load]);

  return {
    list,
    loading,
    more: !!cursor,
    error,
    loadMore: () => {
      if (cursor) load(cursor);
      else load(undefined);
    },
    update: (id, patch) => {
      setList((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    },
  };
}

export default function SettingsPage({
  tabbed,
}: {
  /**
   * Shown as one of the phone's tabs, above the tab bar: 'settings' without
   * the saved stories, which are the 'saved' tab of their own; no links to
   * the groups or back to reading (the tab bar has them).
   */
  tabbed?: { show: 'settings' | 'saved' };
} = {}): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  const router = useRouter();
  const api = useReaderApi();
  const userId = useUserId();
  const m = usePrefs();
  useNewsletters(); // re-render when newsletter names arrive
  const showSaved = !tabbed || tabbed.show === 'saved';
  const showSettings = !tabbed || tabbed.show === 'settings';
  const saved = useSaved(m.signedIn && showSaved);
  const trackRead = m.prefs.trackRead !== false;
  const groupStories = m.prefs.groupStories !== false;
  const rankFeed = m.prefs.rankFeed !== false;
  const showWhy = m.prefs.showWhy !== false;
  const batchSize = m.prefs.batchSize ?? DEFAULT_BATCH;
  const [tasteReset, setTasteReset] = useState<'idle' | 'busy' | 'done'>(
    'idle',
  );
  const active = useMemo(
    () => activeSiteIds(m.prefs, catalog.groupById),
    [m.prefs],
  );

  const siteName = (id: string): string =>
    catalog.siteById.get(id)?.name ??
    m.userSites.find((s) => s.id === id)?.name ??
    id;

  // ─── The reader view over the saved list ──────────────────────────────────
  const [openId, setOpenId] = useState<string | null>(null);
  const [fulls, setFulls] = useState<Record<string, StoryFull>>({});
  const overlay = useRef<PopupHandle | null>(null);
  const [store] = useState(() => createStore<OverlayModel | null>(null));
  const wide = useWide();

  useEffect(() => {
    if (!openId || fulls[openId]) return;
    let live = true;
    api.story(openId).then(
      (full) => {
        if (live && full) setFulls((f) => ({ ...f, [openId]: full }));
      },
      (err: unknown) => {
        console.error('[reader] loading the story failed', err);
      },
    );
    return () => {
      live = false;
    };
  }, [api, openId, fulls]);

  const { list, update } = saved;
  const at = list.findIndex((c) => c.id === openId);
  const card = at >= 0 ? list[at] : undefined;
  useEffect(() => {
    if (!card) {
      store.set(null);
      return;
    }
    store.set({
      card,
      full: fulls[card.id],
      signedIn: true,
      hasPrev: at > 0,
      hasNext: at + 1 < list.length,
      prev: () => {
        const c = list[at - 1];
        if (c) setOpenId(c.id);
      },
      next: () => {
        const c = list[at + 1];
        if (c) setOpenId(c.id);
      },
      close: () => {
        overlay.current?.hide();
      },
      toggleSave: () => {
        const want = !card.saved;
        update(card.id, { saved: want });
        api.save(card.id, want).catch((err: unknown) => {
          console.error('[reader] saving failed', err);
          update(card.id, { saved: !want });
        });
      },
      toggleRead: () => {
        const want = !card.read;
        update(card.id, { read: want });
        api
          .mark([{ s: card.id, r: want, at: Date.now() }])
          .catch((err: unknown) => {
            console.error('[reader] marking failed', err);
            update(card.id, { read: !want });
          });
      },
      signIn: m.signIn,
      account: { api, userId },
      phone: !wide,
    });
  }, [store, card, fulls, at, list, update, api, userId, m.signIn, wide]);

  const openStory = (id: string): void => {
    setOpenId(id);
    if (overlay.current) return;
    overlay.current = router.openPopup(<ReaderOverlay store={store} />, {
      mode: 'transient',
      slideFrom: 'none',
      onClose: () => {
        overlay.current = null;
        setOpenId(null);
      },
    });
  };

  const goHome = (): void => {
    router.replace('', {});
  };

  const failing = m.failing.filter((f) => active.has(f.siteId));

  return (
    <PageLayout
      // PageLayout keeps the sides, the home indicator and the keyboard clear.
      // The top inset is a cobalt strip of our own, matching the header (its
      // padding would also push the page 1 inset past the screen).
      style={{
        paddingTop: 0,
        background: color('page'),
        ...(tabbed ? { height: '100%' } : {}),
      }}
    >
      <div
        aria-hidden="true"
        // A cobalt status-bar band by design: it matches the header, and the
        // page scrolls under it.
        data-safe-area-ok="cobalt status-bar band; the page scrolls under it"
        style={{
          flex: 'none',
          height: 'var(--safe-area-inset-top)',
          background: color('bg'),
        }}
      />
      <ScrollView
        data-id={tabbed?.show === 'saved' ? 'saved-scroll' : 'settings-scroll'}
        hideScrollIndicator
      >
        <div
          style={{
            color: color('text'),
            fontFamily: 'var(--reader-sans)',
            fontSize: 16,
            lineHeight: 1.4,
            minHeight: '100%',
            background: color('page'),
            paddingBottom: 40,
          }}
        >
          <header
            style={{
              background: color('bg'),
              color: color('ink'),
              padding: `20px ${SIDE} 30px`,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 16,
                flexWrap: 'wrap',
              }}
            >
              <p style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
                Ugly News
              </p>
              {!tabbed && (
                <div style={{ display: 'flex', gap: 20 }}>
                  <Pressable
                    as="button"
                    data-id="settings-open-groups"
                    onPress={() => {
                      router.push('groups', {});
                    }}
                    style={textLink}
                  >
                    Groups and sites
                  </Pressable>
                  <Pressable
                    as="button"
                    data-id="settings-back-home"
                    onPress={goHome}
                    style={textLink}
                  >
                    Back to reading
                  </Pressable>
                </div>
              )}
            </div>
            <h1
              style={{
                margin: 0,
                fontSize: 'clamp(34px, 5vw, 56px)',
                fontWeight: 800,
                letterSpacing: -1.5,
                lineHeight: 1,
              }}
            >
              {showSaved && !showSettings ? 'Saved' : 'Settings'}
            </h1>
            {m.error && (
              <p role="alert" style={{ margin: 0, fontWeight: 700 }}>
                {m.error}
              </p>
            )}
          </header>

          {!m.signedIn ? (
            <Section
              title={
                !showSettings
                  ? 'Saved stories'
                  : showSaved
                    ? 'Your sites and saved stories'
                    : 'Your sites'
              }
            >
              <p style={{ margin: '0 0 14px' }}>
                {!showSettings
                  ? 'Sign in to keep the stories you save here.'
                  : showSaved
                    ? 'Sign in to see the sites you added and the stories you saved.'
                    : 'Sign in to see the sites you added.'}
              </p>
              <Button
                data-id="settings-sign-in"
                onClick={m.signIn}
                style={{
                  ...smallButton,
                  minHeight: 50,
                  padding: '0 26px',
                  background: color('bg'),
                  color: color('ink'),
                }}
              >
                Sign in
              </Button>
            </Section>
          ) : !m.loaded && showSettings ? (
            <Section title="My sites">
              {m.error ? (
                <Button
                  data-id="settings-retry"
                  onClick={m.reload}
                  style={{
                    ...smallButton,
                    background: color('tint'),
                    color: color('text'),
                  }}
                >
                  Try again
                </Button>
              ) : (
                <p style={{ margin: 0 }}>Loading.</p>
              )}
            </Section>
          ) : (
            <>
              {showSettings && failing.length > 0 && (
                <Section title="Sites that stopped updating">
                  {failing.map((f) => (
                    <p
                      key={f.siteId}
                      data-id={`failing-${f.siteId}`}
                      style={{ ...row, margin: 0 }}
                    >
                      {f.lastPostAt !== null
                        ? `${siteName(f.siteId)} has not loaded for over a week. Its last post was on ${day(f.lastPostAt)}.`
                        : `${siteName(f.siteId)} has not loaded since ${day(f.since)}.`}
                    </p>
                  ))}
                </Section>
              )}
              {showSettings && (
                <Section title="Reading">
                  <SwitchRow
                    dataId="settings-track-read"
                    on={trackRead}
                    title="Track read status"
                    note="Stories you pass or open leave the Unread list."
                    onToggle={() => {
                      void m.change([{ op: 'trackRead', on: !trackRead }]);
                    }}
                  />
                  <SwitchRow
                    dataId="settings-group-stories"
                    on={groupStories}
                    title="Group the same story"
                    note="When several sites you follow report one story, it shows once, with the other sites a tap away."
                    onToggle={() => {
                      void m
                        .change([{ op: 'groupStories', on: !groupStories }])
                        .then((ok) => {
                          if (ok) announceRegroup();
                        });
                    }}
                  />
                  <SwitchRow
                    dataId="settings-rank-feed"
                    on={rankFeed}
                    title="Rank for me"
                    note="Unread comes best first, in batches, learning from what you open, read and save. Off: newest first."
                    onToggle={() => {
                      void m
                        .change([{ op: 'rankFeed', on: !rankFeed }])
                        .then((ok) => {
                          if (ok) announceRegroup();
                        });
                    }}
                  />
                  {rankFeed && (
                    <div
                      style={row}
                      role="group"
                      aria-label="Stories per batch"
                    >
                      <span style={{ flex: '1 1 200px' }}>
                        <b>Stories per batch</b>
                      </span>
                      {BATCH_SIZES.map((n) => (
                        <Pressable
                          key={n}
                          as="button"
                          data-id={`settings-batch-${n}`}
                          aria-pressed={batchSize === n}
                          onPress={() => {
                            if (batchSize === n) return;
                            void m
                              .change([{ op: 'batchSize', size: n }])
                              .then((ok) => {
                                if (ok) announceRegroup();
                              });
                          }}
                          style={{
                            ...smallButton,
                            border: 0,
                            background:
                              batchSize === n ? color('on') : color('chip'),
                            color:
                              batchSize === n ? color('onInk') : color('text'),
                          }}
                        >
                          {n}
                        </Pressable>
                      ))}
                    </div>
                  )}
                  {rankFeed && (
                    <SwitchRow
                      dataId="settings-show-why"
                      on={showWhy}
                      title="Show why a story is there"
                      note={
                        'A small line on each story, such as "4 of your sites".'
                      }
                      onToggle={() => {
                        void m.change([{ op: 'showWhy', on: !showWhy }]);
                      }}
                    />
                  )}
                  <div style={row}>
                    <span style={{ flex: '1 1 260px' }}>
                      <b>What the feed has learned</b>
                      <br />
                      <span style={{ color: color('muted'), fontSize: 15 }}>
                        Opens, reads and saves are recorded even with read
                        tracking off.
                      </span>
                    </span>
                    <Pressable
                      as="button"
                      data-id="settings-reset-taste"
                      disabled={tasteReset === 'busy'}
                      onPress={() => {
                        setTasteReset('busy');
                        api.tasteReset().then(
                          () => {
                            setTasteReset('done');
                          },
                          (err: unknown) => {
                            console.error('[settings] reset failed', err);
                            setTasteReset('idle');
                          },
                        );
                      }}
                      style={textLink}
                    >
                      {tasteReset === 'done' ? 'Reset done' : 'Reset'}
                    </Pressable>
                  </div>
                </Section>
              )}
              {showSettings && (
                <Section title="My sites">
                  {m.userSites.length === 0 ? (
                    <p style={{ margin: 0 }}>
                      You have not added any sites. Add one by its address on
                      the groups page, under My sites.
                    </p>
                  ) : (
                    m.userSites.map((s) => {
                      const on = active.has(s.id);
                      return (
                        <div key={s.id} data-id={`my-site-${s.id}`} style={row}>
                          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                            <p style={{ margin: 0, fontWeight: 700 }}>
                              {s.name}
                            </p>
                            <p
                              style={{
                                margin: 0,
                                color: color('muted'),
                                fontSize: 14,
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {on ? '' : 'Turned off. '}
                              {s.siteUrl}
                            </p>
                          </div>
                          <div
                            style={{ display: 'flex', gap: 4, flex: 'none' }}
                          >
                            <Button
                              data-id={`my-site-toggle-${s.id}`}
                              variant="secondary"
                              onClick={() => {
                                void m.change([
                                  {
                                    op: on ? 'siteOff' : 'siteOn',
                                    siteId: s.id,
                                  },
                                ]);
                              }}
                              style={{
                                ...smallButton,
                                background: color('tint'),
                                color: color('text'),
                              }}
                            >
                              {on ? 'Turn off' : 'Turn on'}
                            </Button>
                            <Button
                              data-id={`my-site-remove-${s.id}`}
                              variant="ghost"
                              aria-label={`Remove ${s.name}`}
                              onClick={() => {
                                void m
                                  .change([
                                    { op: 'removeMySite', siteId: s.id },
                                  ])
                                  .then((ok) => {
                                    if (ok) m.reload();
                                  });
                              }}
                              style={{ ...smallButton, color: color('text') }}
                            >
                              Remove
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </Section>
              )}
              {showSaved && (
                <Section title="Saved stories">
                  {saved.list.length === 0 &&
                    !saved.loading &&
                    !saved.error && (
                      <p style={{ margin: 0 }}>
                        Nothing saved yet. Save a story while reading to keep it
                        here.
                      </p>
                    )}
                  {saved.list.map((c) => (
                    <Pressable
                      key={c.id}
                      as="button"
                      data-id={`saved-story-${c.id}`}
                      onPress={() => {
                        openStory(c.id);
                      }}
                      style={{
                        ...row,
                        width: '100%',
                        border: 0,
                        borderTop: `1px solid ${color('line')}`,
                        background: 'none',
                        font: 'inherit',
                        color: 'inherit',
                        textAlign: 'start',
                        display: 'block',
                        minHeight: 44,
                      }}
                    >
                      <span
                        style={{
                          display: 'block',
                          fontSize: 14,
                          color: color('muted'),
                        }}
                      >
                        {c.siteName}, {ageText(c.publishedAt, Date.now())}
                        {c.saved ? '' : '. No longer saved'}
                      </span>
                      <span
                        style={{
                          display: 'block',
                          fontSize: 18,
                          fontWeight: 700,
                        }}
                      >
                        {c.title}
                      </span>
                    </Pressable>
                  ))}
                  {saved.loading && <p style={{ margin: 0 }}>Loading.</p>}
                  {saved.error && (
                    <p role="alert" style={{ margin: '0 0 10px' }}>
                      Saved stories did not load.
                    </p>
                  )}
                  {(saved.more || saved.error) && !saved.loading && (
                    <Button
                      data-id="saved-more"
                      onClick={saved.loadMore}
                      style={{
                        ...smallButton,
                        marginTop: 10,
                        background: color('tint'),
                        color: color('text'),
                      }}
                    >
                      {saved.error ? 'Try again' : 'Show more'}
                    </Button>
                  )}
                </Section>
              )}
            </>
          )}
        </div>
      </ScrollView>
    </PageLayout>
  );
}
