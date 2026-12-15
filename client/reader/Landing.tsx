// The landing page (page 0 of the phone pager) and the filter controls it
// shares with the menu popup: the stories-waiting count, Unread / Read / Saved,
// and the groups as filters (several at once).
import React, { useRef } from 'react';
import { Pressable } from 'ugly-app/client';
import { formatUnreadCount } from '../../shared/reader/marks';
import { color } from './theme';
import type { StoryFilter } from './useStories';

export interface ReaderGroup {
  id: string;
  name: string;
}

/** Everything the filter controls show and do. */
export interface FilterModel {
  signedIn: boolean;
  filter: StoryFilter;
  /** The groups offered as filters. */
  groups: ReaderGroup[];
  /** The groups switched on; none means all. */
  selected: string[];
  unreadCount: number | null;
  listLength: number;
  done: boolean;
  setFilter: (filter: StoryFilter) => void;
  toggleGroup: (id: string) => void;
  clearGroups: () => void;
  signIn: () => void;
  openGroups: () => void;
  openSettings: () => void;
}

const VIEWS: { filter: StoryFilter; name: string }[] = [
  { filter: 'unread', name: 'Unread' },
  { filter: 'read', name: 'Read' },
  { filter: 'saved', name: 'Saved' },
];

/** The big number and the words under it. */
export function bigCount(m: FilterModel): { n: string; label: string } {
  if (m.filter === 'unread') {
    if (m.unreadCount === null) return { n: ' ', label: 'stories to read' };
    return {
      n: formatUnreadCount(m.unreadCount),
      label: m.unreadCount === 1 ? 'story to read' : 'stories to read',
    };
  }
  const n = `${m.listLength}${m.done ? '' : '+'}`;
  return { n, label: m.filter === 'read' ? 'already read' : 'saved' };
}

/** Type sizes for the big count on the phone landing page, the menu and the computer. */
const COUNT_SIZES = {
  landing: {
    margin: '22px 0',
    label: 22,
    n: 190,
    spacing: -11,
    line: 0.78,
    nMargin: '0 0 18px -8px',
    min: 148,
  },
  menu: {
    margin: '0',
    label: 18,
    n: 88,
    spacing: -5,
    line: 0.78,
    nMargin: '4px 0 10px -3px',
    min: 70,
  },
  desktop: {
    margin: '0',
    label: 36,
    n: 440,
    spacing: -28,
    line: 0.76,
    nMargin: '0 0 36px -22px',
    min: 334,
  },
} as const;

export function BigCount({
  model,
  size,
}: {
  model: FilterModel;
  size: keyof typeof COUNT_SIZES;
}): React.ReactElement {
  const { n, label } = bigCount(model);
  const z = COUNT_SIZES[size];
  // "999+" must still fit the phone's width.
  const scale = n.length <= 2 ? 1 : n.length === 3 ? 0.8 : 0.6;
  // The phone sizes keep their spacing; the computer's shrinks with the number.
  const k = size === 'desktop' ? scale : 1;
  return (
    <h1
      style={{
        margin: z.margin,
        fontSize: z.label,
        fontWeight: 700,
        lineHeight: 1.1,
      }}
    >
      <span
        data-reader-count=""
        style={{
          display: 'block',
          fontSize: z.n * scale,
          fontWeight: 900,
          letterSpacing: z.spacing * k,
          lineHeight: z.line,
          margin: z.nMargin,
          fontVariantNumeric: 'tabular-nums',
          minHeight: z.min * k,
        }}
      >
        {n}
      </span>
      {label}
    </h1>
  );
}

function pill(on: boolean): React.CSSProperties {
  return {
    background: on ? color('on') : color('chip'),
    color: on ? color('onInk') : color('ink'),
    border: 0,
    font: 'inherit',
    textAlign: 'center',
  };
}

/** Unread / Read / Saved, then the group chips. */
export function Filters({
  model,
  idPrefix = '',
}: {
  model: FilterModel;
  /** Keeps data-ids unique when the menu shows these over the landing page. */
  idPrefix?: string;
}): React.ReactElement {
  const any = model.selected.length > 0;
  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 6,
        }}
      >
        {VIEWS.map((v) => {
          const on = v.filter === model.filter;
          const locked = !model.signedIn && v.filter !== 'unread';
          const n =
            v.filter === 'unread' && model.unreadCount !== null
              ? ` ${formatUnreadCount(model.unreadCount)}`
              : '';
          return (
            <Pressable
              key={v.filter}
              as="button"
              data-id={`${idPrefix}view-${v.filter}`}
              aria-pressed={on}
              onPress={() => {
                if (locked) model.signIn();
                else model.setFilter(v.filter);
              }}
              style={{
                ...pill(on),
                minHeight: 46,
                borderRadius: 23,
                fontWeight: 700,
                fontSize: 15,
              }}
            >
              {v.name}
              {n}
            </Pressable>
          );
        })}
      </div>
      <div style={{ height: 14 }} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <Pressable
          as="button"
          data-id={`${idPrefix}group-all`}
          aria-pressed={!any}
          onPress={model.clearGroups}
          style={{ ...chip(!any) }}
        >
          All groups
        </Pressable>
        {model.groups.map((g) => {
          const on = model.selected.includes(g.id);
          return (
            <Pressable
              key={g.id}
              as="button"
              data-id={`${idPrefix}group-${g.id}`}
              aria-pressed={on}
              onPress={() => {
                model.toggleGroup(g.id);
              }}
              style={{ ...chip(on) }}
            >
              {g.name}
            </Pressable>
          );
        })}
      </div>
    </div>
  );
}

function chip(on: boolean): React.CSSProperties {
  return {
    ...pill(on),
    minHeight: 44,
    padding: '0 14px',
    borderRadius: 22,
    fontSize: 15,
    fontWeight: 500,
  };
}

/** A quiet text button on the cobalt background. */
export function QuietLink({
  'data-id': dataId,
  onPress,
  children,
}: {
  'data-id': string;
  'onPress': () => void;
  'children': React.ReactNode;
}): React.ReactElement {
  return (
    <Pressable
      as="button"
      data-id={dataId}
      onPress={onPress}
      style={{
        minHeight: 44,
        width: '100%',
        border: 0,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        fontSize: 15,
        textAlign: 'center',
        textDecoration: 'underline',
        textUnderlineOffset: 3,
      }}
    >
      {children}
    </Pressable>
  );
}

/** Sign-in or group prompts under the filters. */
export function FilterPrompts({
  model,
  idPrefix = '',
}: {
  model: FilterModel;
  idPrefix?: string;
}): React.ReactElement | null {
  if (!model.signedIn)
    return (
      <QuietLink data-id={`${idPrefix}sign-in`} onPress={model.signIn}>
        Sign in to keep read marks and save stories
      </QuietLink>
    );
  if (model.groups.length === 0)
    return (
      <QuietLink
        data-id={`${idPrefix}choose-groups`}
        onPress={model.openGroups}
      >
        Choose groups to start reading
      </QuietLink>
    );
  return null;
}

/** A finger moving right by this much on the landing page opens the first story. */
const SWIPE_PX = 60;

export function Landing({
  model,
  onStart,
}: {
  model: FilterModel;
  onStart: () => void;
}): React.ReactElement {
  // The pager cannot scroll left of the landing page, so a swipe to the right
  // is caught here: a swipe either way opens the first story.
  const touch = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      data-reader-landing=""
      onTouchStart={(e) => {
        const t = e.changedTouches[0];
        touch.current = t ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const t = e.changedTouches[0];
        const from = touch.current;
        touch.current = null;
        if (!t || !from) return;
        const dx = t.clientX - from.x;
        const dy = t.clientY - from.y;
        if (dx > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) onStart();
      }}
      className="reader-noscrollbar"
      style={{
        height: '100%',
        boxSizing: 'border-box',
        overflowY: 'auto',
        background: color('bg'),
        color: color('ink'),
        fontFamily: 'var(--reader-sans)',
        padding:
          'calc(26px + var(--safe-area-inset-top)) calc(20px + var(--safe-area-inset-right)) calc(22px + var(--safe-area-inset-bottom)) calc(20px + var(--safe-area-inset-left))',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <p style={{ margin: 0, fontSize: 20, fontWeight: 800, lineHeight: 1 }}>
        Ugly News
      </p>
      <BigCount model={model} size="landing" />
      <Filters model={model} />
      <div style={{ height: 8, flex: 'none' }} />
      <FilterPrompts model={model} />
      <div style={{ flex: 1, minHeight: 18 }} />
      <Pressable
        as="button"
        data-id="start-reading"
        onPress={onStart}
        style={{
          flex: 'none',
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
        Swipe to start reading
      </Pressable>
    </div>
  );
}
