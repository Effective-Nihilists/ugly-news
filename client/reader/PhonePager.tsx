// The phone reader: one controlled horizontal Pager. Page 0 is the landing
// page, page i + 1 is story i, and the last page says what comes next (more
// loading, or the end). Moving forward past a story marks it read; moving back,
// changing filters and loading never do (`phoneMarks`, with −1 as the landing).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pager, type PopupOptions } from 'ugly-app/client';
import { useUserId, type PrepareState } from './api';
import { Landing } from './Landing';
import { phoneMarks } from './marking';
import {
  EndPage,
  LOAD_AHEAD,
  useFullStories,
  useReaderSession,
} from './readerSession';
import { StoryCardView } from './StoryCardView';
import { progressOf } from './storiesState';
import { color } from './theme';
import { usePrepareAhead } from './usePrepareAhead';

const MENU_OPTIONS: PopupOptions = {
  slideFrom: 'top',
  backgroundStyle: { alignItems: 'flex-start' },
};

export function PhonePager(): React.ReactElement {
  const userId = useUserId();
  const [index, setIndex] = useState(0);

  // A filter change starts a new list: the landing page, or from the menu
  // the first match.
  const onNewList = useCallback((fromMenu: boolean) => {
    setIndex(fromMenu ? 1 : 0);
  }, []);
  const session = useReaderSession({ onNewList, menuOptions: MENU_OPTIONS });
  const { signedIn, filter, stories, model, openMenu, goHome, signIn } =
    session;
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
          onHome={goHome}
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

  // Story `index` (1-based) of the whole list, not of what has loaded.
  const progress = progressOf(index, stories.total);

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
