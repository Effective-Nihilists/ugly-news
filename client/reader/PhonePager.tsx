// The phone reader: one controlled horizontal Pager. Page 0 is the landing
// page, page i + 1 is story i, and the last page says what comes next (more
// loading, or the end). Moving forward past a story marks it read; moving back,
// changing filters and loading never do (`phoneMarks`, with −1 as the landing).
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Pager,
  Pressable,
  startUglyBotLogin,
  type PopupHandle,
} from 'ugly-app/client';
import { catalog } from '../../shared/reader/catalog';
import type { StoryFull } from '../../shared/reader/types';
import { useRouter } from '../router';
import { useReaderApi, useUserId, type PrepareState } from './api';
import { Landing, type FilterModel, type ReaderGroup } from './Landing';
import { phoneMarks } from './marking';
import { createStore, MenuPopup } from './MenuPopup';
import { StoryCardView } from './StoryCardView';
import { color } from './theme';
import { usePrepareAhead } from './usePrepareAhead';
import { useStories, type StoryFilter } from './useStories';

/** Load the next page of stories when the reader is this close to the end. */
const LOAD_AHEAD = 5;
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
function useFullStories(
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

function EndPage({
  filter,
  loading,
  done,
  error,
  empty,
  unreadLeft,
  onRetry,
  onHome,
}: {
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
    text =
      filter === 'saved'
        ? 'Tap the bookmark on a story to save it.'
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
        padding:
          'calc(90px + var(--safe-area-inset-top)) calc(20px + var(--safe-area-inset-right)) calc(22px + var(--safe-area-inset-bottom)) calc(20px + var(--safe-area-inset-left))',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <h2
        style={{
          margin: 0,
          fontSize: 60,
          fontWeight: 900,
          letterSpacing: -2.5,
          lineHeight: 0.95,
        }}
      >
        {title}
      </h2>
      <p style={{ margin: 0, fontSize: 18, color: color('soft') }}>{text}</p>
      <div style={{ flex: 1 }} />
      <Pressable
        as="button"
        data-id={error ? 'retry-stories' : 'back-to-start'}
        onPress={error ? onRetry : onHome}
        style={{
          minHeight: 58,
          borderRadius: 29,
          border: 0,
          background: color('on'),
          color: color('onInk'),
          font: 'inherit',
          fontSize: 18,
          fontWeight: 800,
          textAlign: 'center',
        }}
      >
        {error ? 'Try again' : 'Back to the start'}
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

export function PhonePager(): React.ReactElement {
  const router = useRouter();
  const userId = useUserId();
  const signedIn = userId !== null;
  const groups = useReaderGroups(userId);

  const [filter, setFilterState] = useState<StoryFilter>('unread');
  const [selected, setSelected] = useState<string[]>([]);
  const [index, setIndex] = useState(0);

  // Signed out, "all groups" means every built-in group.
  const groupIds = signedIn || selected.length > 0 ? selected : ALL_BUILT_IN;
  const stories = useStories(filter, groupIds);
  const { list, markRead, markUnread, toggleSave, loadMore, mergePrepared } =
    stories;
  const listRef = useRef(list);
  listRef.current = list;

  const current = index >= 1 ? list[index - 1] : undefined;
  const next = list[Math.max(index, 0)];
  const { fulls, onPrepared } = useFullStories([current?.id, next?.id], userId);
  const merge = useCallback(
    (states: PrepareState[]) => {
      mergePrepared(states);
      onPrepared(states);
    },
    [mergePrepared, onPrepared],
  );
  usePrepareAhead(list, index - 1, merge);

  // Keep loading ahead of the reader.
  useEffect(() => {
    if (stories.done || stories.loading || stories.error) return;
    if (list.length > 0 && index >= list.length - LOAD_AHEAD) loadMore();
  }, [
    index,
    list.length,
    stories.done,
    stories.loading,
    stories.error,
    loadMore,
  ]);

  const onIndexChange = useCallback(
    (to: number, from: number) => {
      const ids = phoneMarks(from - 1, to - 1, listRef.current);
      if (ids.length > 0) markRead(ids);
      setIndex(to);
    },
    [markRead],
  );

  const menuOpen = useRef<PopupHandle | null>(null);

  /** A filter change starts a new list: the landing page, or from the menu the first match. */
  const changeFilters = useCallback(
    (patch: { filter?: StoryFilter; selected?: string[] }) => {
      if (patch.filter !== undefined) setFilterState(patch.filter);
      if (patch.selected !== undefined) setSelected(patch.selected);
      setIndex(menuOpen.current ? 1 : 0);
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
      listLength: list.length,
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
      list.length,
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
    const handle = router.openPopup(
      <MenuPopup
        store={store}
        onClose={() => {
          handle.hide();
        }}
      />,
      {
        mode: 'transient',
        slideFrom: 'top',
        backgroundStyle: { alignItems: 'flex-start' },
        onClose: () => {
          menuOpen.current = null;
        },
      },
    );
    menuOpen.current = handle;
  }, [router, store]);

  const count = list.length + 2;
  const endIndex = list.length + 1;

  const renderItem = (i: number): React.ReactElement => {
    if (i === 0)
      return (
        <Landing
          model={model}
          onStart={() => {
            setIndex(1);
          }}
        />
      );
    if (i === endIndex)
      return (
        <EndPage
          filter={filter}
          loading={stories.loading}
          done={stories.done}
          error={stories.error}
          empty={list.length === 0}
          unreadLeft={stories.unreadCount}
          onRetry={loadMore}
          onHome={() => {
            // Always a fresh Unread list: stories read on the way leave it,
            // even when the filter was already Unread with no groups.
            changeFilters({ filter: 'unread', selected: [] });
            stories.rebuild();
          }}
        />
      );
    const card = list[i - 1];
    if (!card) return <div />;
    return (
      <StoryCardView
        card={card}
        full={fulls[card.id]}
        signedIn={signedIn}
        onOpenMenu={openMenu}
        onToggleSave={() => {
          toggleSave(card.id);
        }}
        onToggleRead={() => {
          if (card.read) markUnread(card.id);
          else markRead([card.id]);
        }}
        onSignIn={signIn}
      />
    );
  };

  const progress =
    index >= 1 && list.length > 0 ? Math.min(1, index / list.length) : 0;

  return (
    <div
      data-reader-pager=""
      data-reader-index={index}
      style={{
        position: 'relative',
        height: '100dvh',
        width: '100%',
        // A column, so the pager's `flex: 1` fills the height while its width
        // stays the screen's (in a row it would grow to its pages' width).
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: color('page'),
        color: color('text'),
        fontFamily: 'var(--reader-sans)',
        fontSize: 16,
        lineHeight: 1.4,
      }}
    >
      <Pager
        count={count}
        renderItem={renderItem}
        index={index}
        onIndexChange={onIndexChange}
        orientation="horizontal"
      />
      {index >= 1 && (
        <div
          aria-hidden="true"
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
    </div>
  );
}
