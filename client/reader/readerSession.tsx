// What the phone and computer readers share: the groups offered as filters,
// the filter state and its story list, the menu popup, full stories for the
// reader view, and the end page. Each pager owns its own page index.
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Pressable,
  startUglyBotLogin,
  type PopupHandle,
  type PopupOptions,
} from 'ugly-app/client';
import { catalog } from '../../shared/reader/catalog';
import type { StoryFull } from '../../shared/reader/types';
import { useRouter } from '../router';
import { useReaderApi, useUserId, type PrepareState } from './api';
import type { FilterModel, ReaderGroup } from './Landing';
import { createStore, MenuPopup } from './MenuPopup';
import { color } from './theme';
import { useStories, type StoryFilter, type UseStories } from './useStories';

/** Load the next page of stories when the reader is this close to the end. */
export const LOAD_AHEAD = 5;
const MY_SITES_GROUP_ID = 'my-sites';

const ALL_BUILT_IN = catalog.groups.map((g) => g.id);

function groupName(id: string): string {
  if (id === MY_SITES_GROUP_ID) return 'My sites';
  return catalog.groupById.get(id)?.name ?? id;
}

/** The groups offered as filters: the user's own, or every built-in one. */
function useReaderGroups(userId: string | null): ReaderGroup[] {
  const api = useReaderApi();
  const [mine, setMine] = useState<ReaderGroup[] | null>(null);
  useEffect(() => {
    setMine(null);
    if (!userId) return;
    let live = true;
    api.prefsGet().then(
      ({ prefs }) => {
        if (!live) return;
        const ids = [...prefs.groups];
        if (prefs.mySites.length > 0) ids.push(MY_SITES_GROUP_ID);
        setMine(ids.map((id) => ({ id, name: groupName(id) })));
      },
      (err: unknown) => {
        console.error('[reader] loading groups failed', err);
      },
    );
    return () => {
      live = false;
    };
  }, [api, userId]);
  return useMemo(
    () =>
      userId
        ? (mine ?? [])
        : catalog.groups.map((g) => ({ id: g.id, name: g.name })),
    [mine, userId],
  );
}

/** Full stories (`readerStory`) for the one on screen and the next. */
export function useFullStories(
  ids: (string | undefined)[],
  userId: string | null,
): {
  fulls: Record<string, StoryFull>;
  onPrepared: (states: PrepareState[]) => void;
} {
  const api = useReaderApi();
  const [fulls, setFulls] = useState<Record<string, StoryFull>>({});
  const asked = useRef(new Set<string>());
  const fullsRef = useRef(fulls);
  fullsRef.current = fulls;

  // Signing in or out changes what readerStory returns.
  useEffect(() => {
    asked.current = new Set();
    setFulls({});
  }, [userId]);

  const fetchStory = useCallback(
    (id: string) => {
      api.story(id).then(
        (full) => {
          if (full) setFulls((m) => ({ ...m, [id]: full }));
        },
        (err: unknown) => {
          asked.current.delete(id);
          console.error('[reader] loading the story failed', err);
        },
      );
    },
    [api],
  );

  const key = ids.join('|');
  useEffect(() => {
    for (const id of key.split('|')) {
      if (!id || asked.current.has(id)) continue;
      asked.current.add(id);
      fetchStory(id);
    }
  }, [key, fetchStory]);

  // The full article lands after the feed text: fetch the story again once.
  const refetched = useRef(new Set<string>());
  const onPrepared = useCallback(
    (states: PrepareState[]) => {
      for (const st of states) {
        if (st.articleState !== 'full' && st.articleState !== 'preview')
          continue;
        const have = fullsRef.current[st.id];
        if (have?.source !== 'feed' || refetched.current.has(st.id)) continue;
        refetched.current.add(st.id);
        fetchStory(st.id);
      }
    },
    [fetchStory],
  );
  return { fulls, onPrepared };
}

export function EndPage({
  filter,
  loading,
  done,
  error,
  empty,
  unreadLeft,
  onRetry,
  onHome,
  wide = false,
}: {
  /** The computer's end page: bigger type, and copy for a mouse. */
  wide?: boolean;
  filter: StoryFilter;
  loading: boolean;
  done: boolean;
  error: boolean;
  empty: boolean;
  unreadLeft: number | null;
  onRetry: () => void;
  onHome: () => void;
}): React.ReactElement {
  let title: string;
  let text: string;
  if (error) {
    title = 'Could not load';
    text = 'The stories did not arrive. Check the connection and try again.';
  } else if (!done || loading) {
    title = 'Loading';
    text = 'More stories are on the way.';
  } else if (filter === 'unread') {
    title = unreadLeft ? 'Done here' : 'All caught up';
    text = unreadLeft
      ? `${unreadLeft} ${unreadLeft === 1 ? 'story' : 'stories'} still unread in your groups.`
      : 'New stories arrive every hour.';
  } else {
    title = empty ? 'Nothing here yet' : 'That is all';
    if (filter === 'saved')
      text = wide
        ? 'Open a story and click Save to keep it here.'
        : 'Tap the bookmark on a story to save it.';
    else
      text = wide
        ? 'Pages you scroll past show up under Read.'
        : 'Stories you swipe past show up here.';
  }
  return (
    <div
      style={{
        height: '100%',
        boxSizing: 'border-box',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
        padding: wide
          ? '110px 76px 60px'
          : 'calc(90px + var(--safe-area-inset-top)) calc(20px + var(--safe-area-inset-right)) calc(22px + var(--safe-area-inset-bottom)) calc(20px + var(--safe-area-inset-left))',
        display: 'flex',
        flexDirection: 'column',
        alignItems: wide ? 'flex-start' : 'stretch',
        gap: wide ? 18 : 12,
      }}
    >
      <h2
        style={{
          margin: 0,
          fontSize: wide ? 150 : 60,
          fontWeight: 900,
          letterSpacing: wide ? -7 : -2.5,
          lineHeight: wide ? 0.9 : 0.95,
        }}
      >
        {title}
      </h2>
      <p style={{ margin: 0, fontSize: wide ? 22 : 18, color: color('soft') }}>
        {text}
      </p>
      <div style={{ flex: 1 }} />
      <Pressable
        as="button"
        data-id={error ? 'retry-stories' : 'back-to-start'}
        onPress={error ? onRetry : onHome}
        style={{
          minHeight: wide ? 62 : 58,
          borderRadius: wide ? 31 : 29,
          padding: wide ? '0 34px' : 0,
          border: 0,
          background: color('on'),
          color: color('onInk'),
          font: 'inherit',
          fontSize: wide ? 20 : 18,
          fontWeight: 800,
          textAlign: 'center',
        }}
      >
        {error
          ? 'Try again'
          : wide
            ? 'Back to the start, all unread'
            : 'Back to the start'}
      </Pressable>
    </div>
  );
}

function GroupsComingPopup({
  onClose,
}: {
  onClose: () => void;
}): React.ReactElement {
  return (
    <div
      role="dialog"
      aria-label="Groups"
      style={{
        width: 'min(360px, calc(100vw - 32px))',
        boxSizing: 'border-box',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
        borderRadius: 26,
        padding: 20,
        display: 'grid',
        gap: 14,
      }}
    >
      <p style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
        Choosing groups and sites is coming next.
      </p>
      <Pressable
        as="button"
        data-id="close-groups"
        onPress={onClose}
        style={{
          minHeight: 48,
          borderRadius: 24,
          border: 0,
          background: color('on'),
          color: color('onInk'),
          font: 'inherit',
          fontWeight: 800,
          textAlign: 'center',
        }}
      >
        Close
      </Pressable>
    </div>
  );
}

export interface ReaderSession {
  signedIn: boolean;
  filter: StoryFilter;
  stories: UseStories;
  /** What the landing page and the menu show and do. */
  model: FilterModel;
  openMenu: () => void;
  /** True while the menu popup is open. */
  menuIsOpen: () => boolean;
  /** "Back to the start": a fresh Unread list over all groups. */
  goHome: () => void;
  signIn: () => void;
}

/**
 * The filter state, its story list and the menu. A filter change starts a new
 * list and calls `onNewList(fromMenu)`, so the pager can move to the landing
 * page, or from the menu to the first match, without marking anything.
 */
export function useReaderSession({
  onNewList,
  menuOptions,
}: {
  onNewList: (fromMenu: boolean) => void;
  /** Where the menu sits: the pager's popup options. */
  menuOptions: PopupOptions;
}): ReaderSession {
  const router = useRouter();
  const userId = useUserId();
  const signedIn = userId !== null;
  const groups = useReaderGroups(userId);

  const [filter, setFilterState] = useState<StoryFilter>('unread');
  const [selected, setSelected] = useState<string[]>([]);

  // Signed out, "all groups" means every built-in group.
  const groupIds = signedIn || selected.length > 0 ? selected : ALL_BUILT_IN;
  const stories = useStories(filter, groupIds);

  const menuOpen = useRef<PopupHandle | null>(null);
  const onNewListRef = useRef(onNewList);
  onNewListRef.current = onNewList;
  const menuOptionsRef = useRef(menuOptions);
  menuOptionsRef.current = menuOptions;

  const changeFilters = useCallback(
    (patch: { filter?: StoryFilter; selected?: string[] }) => {
      if (patch.filter !== undefined) setFilterState(patch.filter);
      if (patch.selected !== undefined) setSelected(patch.selected);
      onNewListRef.current(menuOpen.current !== null);
    },
    [],
  );

  const signIn = useCallback(() => {
    startUglyBotLogin();
  }, []);

  const openGroups = useCallback(() => {
    let handle: PopupHandle | null = null;
    handle = router.openPopup(
      <GroupsComingPopup
        onClose={() => {
          handle?.hide();
        }}
      />,
      { mode: 'transient' },
    );
  }, [router]);

  const model: FilterModel = useMemo(
    () => ({
      signedIn,
      filter,
      groups,
      selected,
      unreadCount: stories.unreadCount,
      listLength: stories.list.length,
      done: stories.done,
      setFilter: (f) => {
        changeFilters({ filter: f });
      },
      toggleGroup: (id) => {
        changeFilters({
          selected: selected.includes(id)
            ? selected.filter((g) => g !== id)
            : [...selected, id],
        });
      },
      clearGroups: () => {
        changeFilters({ selected: [] });
      },
      signIn,
      openGroups,
    }),
    [
      signedIn,
      filter,
      groups,
      selected,
      stories.unreadCount,
      stories.list.length,
      stories.done,
      changeFilters,
      signIn,
      openGroups,
    ],
  );

  const [store] = useState(() => createStore<FilterModel | null>(null));
  useEffect(() => {
    store.set(model);
  }, [store, model]);

  const openMenu = useCallback(() => {
    if (menuOpen.current) return;
    const options = menuOptionsRef.current;
    const handle = router.openPopup(
      <MenuPopup
        store={store}
        onClose={() => {
          handle.hide();
        }}
      />,
      {
        ...options,
        mode: 'transient',
        onClose: () => {
          menuOpen.current = null;
          options.onClose?.();
        },
      },
    );
    menuOpen.current = handle;
  }, [router, store]);

  const menuIsOpen = useCallback(() => menuOpen.current !== null, []);

  const { rebuild } = stories;
  const goHome = useCallback(() => {
    // Always a fresh Unread list: stories read on the way leave it, even when
    // the filter was already Unread with no groups.
    changeFilters({ filter: 'unread', selected: [] });
    rebuild();
  }, [changeFilters, rebuild]);

  return {
    signedIn,
    filter,
    stories,
    model,
    openMenu,
    menuIsOpen,
    goHome,
    signIn,
  };
}
