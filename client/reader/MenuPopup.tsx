// The menu: the landing page's controls as a popup over the story. Opened with
// `openPopup`, whose content is fixed when it opens, so it reads the live
// filter state from a small store the pager updates on every render.
import React, { useSyncExternalStore } from 'react';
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
}: {
  store: Store<FilterModel | null>;
  onClose: () => void;
}): React.ReactElement | null {
  const model = useSyncExternalStore(store.subscribe, store.get);
  if (!model) return null;
  return (
    <div
      role="dialog"
      aria-label="Menu"
      // Paints through the top inset on purpose; its controls are padded clear.
      data-safe-area-container=""
      className="reader-noscrollbar"
      style={{
        width:
          'calc(100vw - 16px - var(--safe-area-inset-left) - var(--safe-area-inset-right))',
        maxWidth: 520,
        maxHeight: 'calc(100dvh - 8px - var(--safe-area-inset-bottom))',
        // A floating card 8px from the top, or on a phone with a notch a
        // sheet that runs up under it (so no strip of dimmed page shows there).
        marginTop: NOTCH_ZERO('8px'),
        boxSizing: 'border-box',
        overflowY: 'auto',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
        borderRadius: `${NOTCH_ZERO('26px')} ${NOTCH_ZERO('26px')} 26px 26px`,
        padding: 'calc(16px + var(--safe-area-inset-top)) 14px 16px',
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
