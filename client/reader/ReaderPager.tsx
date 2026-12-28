// The reader, on a computer and on a phone: one controlled vertical Pager.
// Page 0 is the landing page, page p + 1 is spread p (`packSpreads`: up to five
// stories on a computer, three on a phone, grouped by topic), and the last page says what comes
// next. A phone turns pages by swiping up and down; a computer turns one page
// per wheel notch or trackpad flick, and with the arrow keys, Page Up, Page
// Down and Space. Tapping a story opens it in the reader view. Moving forward
// past a page marks its stories read (`desktopMarks`); opening a story marks
// that one, and Next in the reader view marks the story left (`phoneMarks`).
// Moving back, changing filters and loading never mark, and with "Track read
// status" off in the menu nothing marks at all.
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Pager, type PopupHandle } from 'ugly-app/client';
import {
  PAGE_ROOM,
  PHONE_PAGE_ROOM,
  PHONE_TEXT_SLOTS,
  settledSpreads,
} from '../../shared/reader/layout';
import { useRouter } from '../router';
import { useReaderApi, useUserId } from './api';
import { DesktopLanding, PageControls, SpreadPage } from './DesktopPages';
import { Landing } from './Landing';
import { handoffFromOtherLayout, registerReader } from './layoutHandoff';
import { useLoadTrace } from './loadTrace';
import { READ_AFTER_MS, useEngage } from './engage';
import { desktopMarks, phoneMarks } from './marking';
import { createStore } from './MenuPopup';
import { usePagerTrace } from './pagerTrace';
import { placedCells, type FrozenLayouts } from './spreadCells';
import {
  EndPage,
  LOAD_AHEAD,
  useFullStories,
  useReaderSession,
} from './readerSession';
import { ReaderOverlay, type OverlayModel } from './ReaderOverlay';
import { onSitesDropped } from './siteDrops';
import { progressOf } from './storiesState';
import { engageBatch } from './storyCard';
import { color } from './theme';
import { usePrepareAhead } from './usePrepareAhead';
import { versionCard, versionsOf } from './versions';

const GroupsPage = React.lazy(() => import('../pages/GroupsPage'));

// On a phone the menu button sits at the bottom left, so the menu rises from
// the bottom (feedback 2026-12-16).
const PHONE_MENU_OPTIONS = {
  slideFrom: 'bottom',
  backgroundStyle: { alignItems: 'flex-end' },
} as const;

const MENU_OPTIONS = {
  slideFrom: 'top',
  backgroundStyle: {
    alignItems: 'flex-start',
    justifyContent: 'flex-start',
    // The menu adds 8 px at the top: 16 px from the corner, as in the mockup.
    padding: '8px 16px',
  },
} as const;

/** Keys that turn a page, as the Pager reads them. */
function keyStep(e: KeyboardEvent): number {
  switch (e.key) {
    case 'ArrowDown':
    case 'PageDown':
      return 1;
    case 'ArrowUp':
    case 'PageUp':
      return -1;
    case ' ':
      return e.shiftKey ? -1 : 1;
    default:
      return 0;
  }
}

/** What the phone's tab shell asks of the reader. */
export interface ReaderHandle {
  openMenu: () => void;
  /** A fresh Unread list from the landing page. */
  goHome: () => void;
}

export function ReaderPager({
  phone = false,
  tabs,
}: {
  /** The phone reader: three stories a page, swiped up and down. */
  phone?: boolean;
  /**
   * The phone's tab shell (`PhoneTabs`): the reader fills the space above the
   * tab bar, Feed opens the menu, and the menu's groups and settings links
   * switch tabs. `active` is false while another tab is showing.
   */
  tabs?: {
    active: boolean;
    handle: React.RefObject<ReaderHandle | null>;
    onUnreadCount?: (n: number | null) => void;
    openGroups: () => void;
    openSettings: () => void;
  };
}): React.ReactElement {
  const router = useRouter();
  const userId = useUserId();
  const api = useReaderApi();
  const account = useMemo(() => ({ api, userId }), [api, userId]);
  // Arriving from the other layout (an iPad turned across 900 px): its list,
  // filter, open story and place (`layoutHandoff`).
  const [handoff] = useState(() => handoffFromOtherLayout(phone));
  const [index, setIndex] = useState(0);
  /** The story open in the reader view. */
  const [openId, setOpenId] = useState<string | null>(
    () => handoff?.openId ?? null,
  );
  /** The story whose page to open on, until its page is packed. */
  const [restoreId, setRestoreId] = useState<string | null>(
    () => handoff?.anchorId ?? null,
  );

  /** Each page's layout, kept from when it was first on screen. */
  const frozen = useRef<FrozenLayouts>(new Map());
  /** The pages reached so far, as story ids: they never repack. */
  const [pinned, setPinned] = useState<string[][]>([]);
  const onNewList = useCallback((fromMenu: boolean) => {
    setRestoreId(null);
    setIndex(fromMenu ? 1 : 0);
    frozen.current = new Map();
    setPinned([]);
  }, []);
  const tabNav = useMemo(
    () =>
      tabs
        ? { openGroups: tabs.openGroups, openSettings: tabs.openSettings }
        : undefined,
    [tabs?.openGroups, tabs?.openSettings], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const session = useReaderSession({
    handoff,
    onNewList,
    menuOptions: phone ? PHONE_MENU_OPTIONS : MENU_OPTIONS,
    ...(tabNav ? { nav: tabNav } : {}),
  });
  const { signedIn, filter, stories, model, openMenu, menuIsOpen, goHome } =
    session;
  const tabHandle = tabs?.handle;
  useEffect(() => {
    if (!tabHandle) return;
    tabHandle.current = { openMenu, goHome };
    return () => {
      tabHandle.current = null;
    };
  }, [tabHandle, openMenu, goHome]);
  const onUnreadCount = tabs?.onUnreadCount;
  useEffect(() => {
    onUnreadCount?.(stories.unreadCount);
  }, [onUnreadCount, stories.unreadCount]);
  const {
    list: loaded,
    markRead,
    markUnread,
    toggleSave,
    loadMore,
    mergePrepared,
    dropSites,
  } = stories;

  // Only pages that more stories cannot change (`settledSpreads`): a page
  // that could still gain stories of its topic waits for the next batch (or
  // the end of the list), so nothing on screen reflows or slips past unread
  // when a batch arrives.
  // On a phone a page of stories with no pictures holds four. A picture
  // that fails changes how the pages ahead pack, so the pages already reached
  // are pinned: nothing on screen or behind it moves.
  const spreads = useMemo(
    () =>
      phone
        ? settledSpreads(loaded, stories.done, PHONE_PAGE_ROOM, {
            textOnlySlots: PHONE_TEXT_SLOTS,
            pinned,
          })
        : settledSpreads(loaded, stories.done, PAGE_ROOM, { pinned }),
    [loaded, stories.done, phone, pinned],
  );
  useEffect(() => {
    const reached = Math.min(index, spreads.length);
    if (reached <= pinned.length) return;
    setPinned(spreads.slice(0, reached).map((s) => s.cards.map((c) => c.id)));
  }, [index, spreads, pinned.length]);
  // The list in page order (pages group stories by topic, so they are not in
  // the loaded order), then the stories still held back: the reader view's
  // Next, preparing ahead and counting all follow the pages.
  const list = useMemo(() => {
    const onPages = spreads.flatMap((s) => s.cards);
    const placed = new Set(onPages.map((c) => c.id));
    return [...onPages, ...loaded.filter((c) => !placed.has(c.id))];
  }, [spreads, loaded]);
  // Open on the page that holds the handed-over story, as soon as this
  // layout has packed it (set during render, so the pager never shows the
  // landing page first). Setting the index makes no marks.
  if (restoreId) {
    const at = spreads.findIndex((sp) =>
      sp.cards.some((c) => c.id === restoreId),
    );
    if (at >= 0) {
      setRestoreId(null);
      setIndex(at + 1);
    } else if (stories.done) {
      setRestoreId(null);
    }
  }

  const { trackRead } = session;
  const hidden = !!session.picker || (tabs ? !tabs.active : false);
  const engage = useEngage();
  /** Stories opened in the reader view this session: passing them is no skip. */
  const opened = useRef(new Set<string>());
  const latest = useRef({ list, spreads, index, openId, trackRead, hidden });
  latest.current = { list, spreads, index, openId, trackRead, hidden };

  // What the other layout's reader takes over if the width crosses 900 px
  // (`layoutHandoff`): read through refs, so it is current whenever asked.
  const handoffSource = useRef({
    filter: session.filter,
    selected: session.selected,
    snapshot: stories.snapshot,
  });
  handoffSource.current = {
    filter: session.filter,
    selected: session.selected,
    snapshot: stories.snapshot,
  };
  useEffect(
    () =>
      registerReader({
        phone,
        read: () => {
          const { spreads: s, index: at, openId: open } = latest.current;
          const src = handoffSource.current;
          return {
            filter: src.filter,
            selected: src.selected,
            stories: src.snapshot(),
            anchorId: at >= 1 ? (s[at - 1]?.cards[0]?.id ?? null) : null,
            openId: open,
          };
        },
      }),
    [phone],
  );

  // A site turned off or a group unfollowed (site popup, groups page): its
  // stories leave the list at once, except on pages already passed and the
  // story open in the reader view (feedback 2026-12-16).
  useEffect(
    () =>
      onSitesDropped((siteIds) => {
        const { spreads: s, index: at, openId: open } = latest.current;
        const keep = new Set<string>();
        for (let p = 0; p < at - 1 && p < s.length; p++)
          for (const c of s[p]!.cards) keep.add(c.id);
        if (open) keep.add(open);
        dropSites(siteIds, keep);
      }),
    [dropSites],
  );
  // Fewer stories can mean fewer pages: never past the last one.
  useEffect(() => {
    const last = spreads.length + 1;
    if (index > last) setIndex(last);
  }, [index, spreads.length]);

  const openAt = openId ? list.findIndex((c) => c.id === openId) : -1;
  const openCard = openAt >= 0 ? list[openAt] : undefined;
  const afterOpen = openAt >= 0 ? list[openAt + 1] : undefined;
  // Another site's version of the open story, picked in the reader view.
  const [versionId, setVersionId] = useState<string | null>(null);
  const [versionSaved, setVersionSaved] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setVersionId(null);
  }, [openId]);
  const { fulls } = useFullStories(
    [openCard?.id, afterOpen?.id, versionId ?? undefined],
    userId,
  );
  const shownCard =
    openCard && versionId
      ? (versionCard(openCard, versionId, fulls[versionId], versionSaved) ??
        openCard)
      : openCard;
  // Prepare ahead of the open story, or of the page on screen.
  const firstOnPage = useMemo(() => {
    let n = 0;
    for (let p = 0; p < index - 1 && p < spreads.length; p++)
      n += spreads[p]!.cards.length;
    return index >= 1 ? n : -1;
  }, [index, spreads]);
  usePrepareAhead(list, openAt >= 0 ? openAt : firstOnPage, mergePrepared);

  // Keep loading ahead of the reader, by page and in the reader view.
  useEffect(() => {
    if (stories.done || stories.loading || stories.error) return;
    if (list.length === 0) return;
    // A page early, so the held-back page is filled before the reader needs it.
    const nearPage = index >= spreads.length - 1;
    const nearStory = openAt >= 0 && openAt >= list.length - LOAD_AHEAD;
    if (nearPage || nearStory) loadMore();
  }, [
    index,
    openAt,
    spreads.length,
    list.length,
    stories.done,
    stories.loading,
    stories.error,
    loadMore,
  ]);

  const rootRef = useRef<HTMLDivElement>(null);
  const trace = usePagerTrace(rootRef, index, spreads.length + 2);
  // Owner, 2026-12-15: in Studio's iPhone app the reader scrolled past the
  // landing page by itself on load, and nothing in the reader or the shell
  // scrolls it. Until the reader's first touch, key, wheel or click, a page
  // turn is refused: the Pager swings back, and the log says where it was.
  const touched = useRef(false);
  // Feedback 2026-12-17, "I lost my place when phone rotated": turning the
  // phone resizes the pager, and the scroller's settling after the resize
  // reads as a turn to page 0. Until the next input after a change of width,
  // a turn is refused the same way, and the Pager swings back to the page.
  const turned = useRef(false);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const mark = () => {
      touched.current = true;
      turned.current = false;
    };
    let width = window.innerWidth;
    const onResize = () => {
      // Width only: a phone's toolbars changing the height are no turn.
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      turned.current = true;
    };
    window.addEventListener('resize', onResize);
    const kinds = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
    for (const k of kinds)
      root.addEventListener(k, mark, { capture: true, passive: true });
    window.addEventListener('keydown', mark, { capture: true });
    return () => {
      for (const k of kinds)
        root.removeEventListener(k, mark, { capture: true });
      window.removeEventListener('keydown', mark, { capture: true });
      window.removeEventListener('resize', onResize);
    };
  }, []);
  const loadTrace = useLoadTrace(rootRef, touched);

  const onIndexChange = useCallback(
    (to: number, from: number) => {
      if (!touched.current) {
        const el = rootRef.current?.querySelector('[data-pager-scroller]');
        console.warn(
          `[reader/pager] refused ${from}->${to} before any input: top=${el?.scrollTop ?? '?'} h=${el?.clientHeight ?? '?'} | ${loadTrace()}`,
        );
        return;
      }
      if (turned.current) {
        console.warn(
          `[reader/pager] refused ${from}->${to} after the window turned, before any input`,
        );
        return;
      }
      trace(from, to);
      setRestoreId(null);
      const { spreads: s, trackRead: track } = latest.current;
      // Phone: moving past a ranked story without opening it is a skip.
      if (phone)
        for (let p = Math.max(from - 1, 0); p < to - 1 && p < s.length; p++)
          for (const c of s[p]!.cards)
            if (c.batch && c.why?.kind !== 'older' && !opened.current.has(c.id))
              engage(c.id, 'skip', engageBatch(c));
      const ids = track ? desktopMarks(from - 1, to - 1, s) : [];
      if (ids.length > 0) markRead(ids);
      setIndex(to);
    },
    [markRead, trace, loadTrace, phone, engage],
  );

  // ─── Focus and keys ───────────────────────────────────────────────────────
  // Not on a phone: it has no keys to page with, and a focused full-screen
  // pager reads as "hidden behind the keyboard" whenever any keyboard opens.
  const focusPager = useCallback(() => {
    if (phone) return;
    const el = rootRef.current?.querySelector<HTMLElement>(
      '[aria-roledescription="carousel"]',
    );
    el?.focus({ preventScroll: true });
  }, [phone]);
  useEffect(() => {
    focusPager();
  }, [focusPager]);

  const count = spreads.length + 2;
  // The Pager pages when it has focus. Keys that land anywhere else on the
  // reader (the page body, a story button) turn the page here instead.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (latest.current.openId !== null || menuIsOpen()) return;
      // Another tab is showing: its keys are its own.
      if (latest.current.hidden) return;
      const t = e.target;
      const root = rootRef.current;
      const onBody = t === document.body || t === document.documentElement;
      if (!onBody && !(t instanceof Node && root?.contains(t))) return;
      // Space on a button presses it.
      if (e.key === ' ' && t instanceof HTMLButtonElement) return;
      const d = keyStep(e);
      if (d === 0) return;
      e.preventDefault();
      const from = latest.current.index;
      const to = Math.max(0, Math.min(count - 1, from + d));
      focusPager();
      if (to !== from) onIndexChange(to, from);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [count, focusPager, menuIsOpen, onIndexChange]);

  // ─── The reader view ──────────────────────────────────────────────────────
  const overlay = useRef<PopupHandle | null>(null);
  const [overlayStore] = useState(() => createStore<OverlayModel | null>(null));

  const openStory = useCallback(
    (id: string) => {
      if (latest.current.trackRead) markRead([id]);
      setOpenId(id);
      opened.current.add(id);
      {
        const c = latest.current.list.find((x) => x.id === id);
        engage(id, 'open', c ? engageBatch(c) : undefined);
      }
      if (overlay.current) return;
      overlay.current = router.openPopup(
        <ReaderOverlay store={overlayStore} />,
        {
          mode: 'transient',
          slideFrom: 'none',
          onClose: () => {
            overlay.current = null;
            setOpenId(null);
            // Back on the page it came from, ready for keys again.
            focusPager();
          },
        },
      );
    },
    [router, overlayStore, markRead, focusPager, engage],
  );

  const step = useCallback(
    (n: 1 | -1) => {
      const { list: l, openId: id } = latest.current;
      const at = l.findIndex((c) => c.id === id);
      const to = at + n;
      if (at < 0 || to < 0 || to >= l.length) return;
      // Forward marks the story left, as a phone swipe does; back marks nothing.
      const ids = latest.current.trackRead ? phoneMarks(at, to, l) : [];
      if (ids.length > 0) markRead(ids);
      const next = l[to]!;
      setOpenId(next.id);
      opened.current.add(next.id);
      engage(next.id, 'open', engageBatch(next));
    },
    [markRead, engage],
  );

  const overlayModel: OverlayModel | null = useMemo(() => {
    if (!openCard || !shownCard) return null;
    const lead = shownCard.id === openCard.id;
    return {
      card: shownCard,
      full: fulls[shownCard.id],
      versions: versionsOf(openCard),
      showVersion: (id: string) => {
        if (latest.current.trackRead) markRead([id]);
        engage(id, 'open');
        setVersionId(id === openCard.id ? null : id);
      },
      signedIn,
      hasPrev: openAt > 0,
      hasNext: openAt + 1 < list.length,
      prev: () => {
        step(-1);
      },
      next: () => {
        step(1);
      },
      close: () => {
        overlay.current?.hide();
      },
      toggleSave: () => {
        if (!shownCard.saved)
          engage(shownCard.id, 'save', engageBatch(shownCard));
        if (lead) toggleSave(openCard.id);
        else
          toggleSave(shownCard.id, {
            saved: shownCard.saved,
            onChange: (saved) => {
              setVersionSaved((m) => ({ ...m, [shownCard.id]: saved }));
            },
          });
      },
      toggleRead: () => {
        if (shownCard.read) markUnread(shownCard.id);
        else markRead([shownCard.id]);
      },
      onOriginal: () => {
        engage(shownCard.id, 'original', engageBatch(shownCard));
      },
      lessLikeThis: () => {
        engage(shownCard.id, 'less', engageBatch(shownCard));
        markRead([shownCard.id]);
        overlay.current?.hide();
      },
      signIn: session.signIn,
      account,
      phone,
    };
  }, [
    engage,
    account,
    phone,
    openCard,
    shownCard,
    openAt,
    fulls,
    signedIn,
    list.length,
    step,
    toggleSave,
    markRead,
    markUnread,
    session.signIn,
  ]);
  // A story kept open in the reader view for READ_AFTER_MS was read.
  const readingId = openId === null ? null : (shownCard?.id ?? null);
  const readingBatch = shownCard ? engageBatch(shownCard) : undefined;
  useEffect(() => {
    if (!readingId) return;
    const t = setTimeout(() => {
      engage(readingId, 'read', readingBatch);
    }, READ_AFTER_MS);
    return () => {
      clearTimeout(t);
    };
  }, [readingId, readingBatch, engage]);

  // Before paint, so the popup never shows the story it showed last.
  useLayoutEffect(() => {
    overlayStore.set(overlayModel);
  }, [overlayStore, overlayModel]);

  // A filter change (from the menu) leaves the open story behind.
  useEffect(() => {
    if (openId !== null && openAt < 0) overlay.current?.hide();
  }, [openId, openAt]);

  // ─── Pages ────────────────────────────────────────────────────────────────
  const endIndex = spreads.length + 1;

  const shown = index >= 1 ? spreads[index - 1] : undefined;

  const renderItem = (i: number): React.ReactElement => {
    if (i === 0) {
      const start = () => {
        setIndex(1);
      };
      return phone ? (
        <Landing model={model} onStart={start} />
      ) : (
        <DesktopLanding model={model} onStart={start} />
      );
    }
    if (i === endIndex)
      return (
        <EndPage
          wide={!phone}
          filter={filter}
          loading={stories.loading}
          done={stories.done}
          error={stories.error}
          empty={list.length === 0}
          unreadLeft={stories.unreadCount}
          onRetry={loadMore}
          onHome={goHome}
          nextBatch={
            filter === 'unread' &&
            stories.ranked &&
            stories.more &&
            stories.done &&
            !stories.loading
              ? {
                  size: Math.max(
                    1,
                    list.filter((c) => c.batch === list.at(-1)?.batch).length,
                  ),
                  onNext: stories.loadNext,
                }
              : undefined
          }
        />
      );
    const spread = spreads[i - 1];
    if (!spread) return <div />;
    return (
      <SpreadPage
        spread={spread}
        cells={placedCells(spread, i - 1, frozen.current, i === index, phone)}
        pageIndex={i - 1}
        phone={phone}
        onOpen={openStory}
        onOpenMenu={openMenu}
      />
    );
  };

  // Stories on the pages up to and including this one, of the whole list.
  const seen = useMemo(
    () => spreads.slice(0, index).reduce((n, s) => n + s.cards.length, 0),
    [spreads, index],
  );
  const progress = progressOf(seen, stories.total);

  return (
    <div
      ref={rootRef}
      {...(phone ? { 'data-reader-pager': '' } : { 'data-reader-desktop': '' })}
      data-reader-index={index}
      // Each page is a full-screen slide (role=group) under the notch by
      // design; its stories are padded clear of the insets (SpreadPage).
      data-safe-area-ok="full-screen pager pages pad their content clear of the insets"
      style={{
        position: 'relative',
        // In the tab shell, the space above the tab bar.
        height: tabs ? '100%' : '100dvh',
        width: '100%',
        // Grid tracks that cannot grow, so the pager is exactly the window.
        // (In a flex column its min-height would follow its pages, and each
        // page is sized from the pager: it grew to 33,554,432 px.)
        display: 'grid',
        gridTemplateRows: 'minmax(0, 1fr)',
        gridTemplateColumns: 'minmax(0, 1fr)',
        overflow: 'hidden',
        background: color('page'),
        color: color('text'),
        fontFamily: 'var(--reader-sans)',
        fontSize: 16,
        lineHeight: 1.4,
      }}
    >
      {session.picker && (
        <React.Suspense fallback={null}>
          <GroupsPage
            key={userId}
            picker={{ initial: session.picker, finish: session.finishPicker }}
          />
        </React.Suspense>
      )}
      <Pager
        count={count}
        renderItem={renderItem}
        index={index}
        onIndexChange={onIndexChange}
        orientation="vertical"
        wheelPaging
      />
      {phone && !tabs && shown && (
        // One set of controls, fixed over the pages: the stories scroll
        // under them (owner, 2026-12-15).
        <div
          data-reader-controls={index}
          style={{ position: 'absolute', bottom: 0, left: 0, right: 0 }}
        >
          <PageControls
            pageId={shown.cards[0]?.id ?? String(index - 1)}
            onOpenMenu={openMenu}
            phone
          />
        </div>
      )}
      {/* In the tab shell the Feed badge counts down instead: a line here
          would ragged the tab bar's hard top edge. */}
      {phone && !tabs && index >= 1 && (
        <div
          aria-hidden="true"
          data-safe-area-ok="reading-progress line along the bottom edge"
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            height: 4,
            width: `${progress * 100}%`,
            background: color('bg'),
            transition: 'width 0.2s',
            pointerEvents: 'none',
          }}
        />
      )}
      {!phone && index >= 1 && index < endIndex && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 36,
            top: 90,
            bottom: 90,
            width: 4,
            borderRadius: 2,
            background: color('line'),
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              width: 4,
              borderRadius: 2,
              background: color('bg'),
              height: `${progress * 100}%`,
              transition: 'height 0.3s',
            }}
          />
        </div>
      )}
    </div>
  );
}
