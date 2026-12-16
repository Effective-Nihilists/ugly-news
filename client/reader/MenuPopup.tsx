// The menu: the landing page's controls as a popup over the story. Opened with
// `openPopup`, whose content is fixed when it opens, so it reads the live
// filter state from a small store the pager updates on every render.
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable } from 'ugly-app/client';
import {
  BigCount,
  FilterPrompts,
  Filters,
  QuietLink,
  type FilterModel,
} from './Landing';
import { color } from './theme';

/** `v` with no top safe-area inset, 0 with one. */
const NOTCH_ZERO = (v: string): string =>
  `max(0px, calc(${v} - var(--safe-area-inset-top) * 1000))`;

export interface Store<T> {
  get: () => T;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function MenuPopup({
  store,
  onClose,
  fromBottom = false,
}: {
  store: Store<FilterModel | null>;
  onClose: () => void;
  /** A sheet from the bottom edge (the phone), under the home indicator. */
  fromBottom?: boolean;
}): React.ReactElement | null {
  const model = useSyncExternalStore(store.subscribe, store.get);
  if (!model) return null;
  const sheet: React.CSSProperties = fromBottom
    ? {
        maxHeight: 'calc(100dvh - 8px - var(--safe-area-inset-top))',
        borderRadius: '26px 26px 0 0',
        padding: '16px 14px calc(16px + var(--safe-area-inset-bottom))',
      }
    : {
        maxHeight: 'calc(100dvh - 8px - var(--safe-area-inset-bottom))',
        // A floating card 8px from the top, or on a phone with a notch a
        // sheet that runs up under it (so no strip of dimmed page shows there).
        marginTop: NOTCH_ZERO('8px'),
        borderRadius: `${NOTCH_ZERO('26px')} ${NOTCH_ZERO('26px')} 26px 26px`,
        padding: 'calc(16px + var(--safe-area-inset-top)) 14px 16px',
      };
  return (
    <div
      role="dialog"
      aria-label="Menu"
      // Paints through the top (or bottom) inset on purpose; its controls are
      // padded clear.
      data-safe-area-container=""
      className="reader-noscrollbar"
      style={{
        width:
          'calc(100vw - 16px - var(--safe-area-inset-left) - var(--safe-area-inset-right))',
        maxWidth: 520,
        ...sheet,
        boxSizing: 'border-box',
        overflowY: 'auto',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          margin: '0 4px 16px',
        }}
      >
        <BigCount model={model} size="menu" />
        <Pressable
          as="button"
          data-id="close-menu"
          aria-label="Close"
          onPress={onClose}
          style={{
            alignSelf: 'flex-start',
            width: 44,
            height: 44,
            display: 'grid',
            placeItems: 'center',
            border: 0,
            background: 'none',
            color: 'inherit',
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M2 2l14 14M16 2 2 16" />
          </svg>
        </Pressable>
      </div>
      <Filters model={model} idPrefix="menu-" />
      {!model.signedIn && <FilterPrompts model={model} idPrefix="menu-" />}
      {model.signedIn && <ReadControls model={model} />}
      <div style={{ display: 'grid', gap: 4, marginTop: 16 }}>
        <Pressable
          as="button"
          data-id="keep-reading"
          onPress={onClose}
          style={{
            minHeight: 54,
            borderRadius: 27,
            border: 0,
            background: color('on'),
            color: color('onInk'),
            font: 'inherit',
            fontWeight: 800,
            textAlign: 'center',
          }}
        >
          Keep reading
        </Pressable>
        {/* Signed out, the groups page is still there to browse. */}
        <QuietLink data-id="open-groups" onPress={model.openGroups}>
          Choose groups and sites
        </QuietLink>
        {model.signedIn && (
          <QuietLink data-id="open-settings" onPress={model.openSettings}>
            Settings
          </QuietLink>
        )}
      </div>
    </div>
  );
}

/**
 * "Track read status" and "Mark all read" (owner, 2026-12-15). Tracking off,
 * turning pages and opening stories leave them unread. "Mark all read" asks
 * for a second tap, so a stray one does not empty the list.
 */
function ReadControls({ model }: { model: FilterModel }): React.ReactElement {
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>(
    'idle',
  );
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => {
      setConfirm(false);
    }, 4000);
    return () => {
      clearTimeout(t);
    };
  }, [confirm]);
  const unread = model.unreadCount ?? 0;
  const markAll = () => {
    if (!confirm) {
      setConfirm(true);
      setState('idle');
      return;
    }
    setConfirm(false);
    setState('busy');
    model.markAllRead().then(
      () => {
        setState('done');
      },
      (err: unknown) => {
        console.error('[reader] mark all read failed', err);
        setState('failed');
      },
    );
  };
  const markLabel =
    state === 'busy'
      ? 'Marking…'
      : state === 'done'
        ? 'All marked read'
        : state === 'failed'
          ? 'That did not work. Try again'
          : confirm
            ? 'Tap again to mark them all read'
            : 'Mark all read';
  const row: React.CSSProperties = {
    minHeight: 50,
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '0 16px',
    boxSizing: 'border-box',
    border: 0,
    borderRadius: 25,
    background: color('chip'),
    color: 'inherit',
    font: 'inherit',
    fontSize: 16,
    fontWeight: 700,
    textAlign: 'left',
  };
  return (
    <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
      <Pressable
        as="button"
        aria-pressed={model.trackRead}
        data-id="menu-track-read"
        onPress={() => {
          model.setTrackRead(!model.trackRead);
        }}
        style={row}
      >
        <span>Track read status</span>
        <span
          aria-hidden="true"
          style={{
            flex: 'none',
            width: 46,
            height: 28,
            borderRadius: 14,
            background: model.trackRead ? color('on') : 'rgba(0,0,0,0.25)',
            position: 'relative',
            transition: 'background 0.15s',
          }}
        >
          <span
            style={{
              position: 'absolute',
              top: 3,
              left: model.trackRead ? 21 : 3,
              width: 22,
              height: 22,
              borderRadius: 11,
              background: model.trackRead ? color('onInk') : '#fff',
              transition: 'left 0.15s',
            }}
          />
        </span>
      </Pressable>
      {model.filter === 'unread' && (
        <Pressable
          as="button"
          data-id="menu-mark-all-read"
          disabled={state === 'busy' || (unread === 0 && !confirm)}
          onPress={markAll}
          style={{
            ...row,
            justifyContent: 'center',
            background: confirm ? color('on') : color('chip'),
            color: confirm ? color('onInk') : 'inherit',
            opacity: unread === 0 && state !== 'done' ? 0.5 : 1,
          }}
        >
          <span aria-live="polite">{markLabel}</span>
        </Pressable>
      )}
    </div>
  );
}
