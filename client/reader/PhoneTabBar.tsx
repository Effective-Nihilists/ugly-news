// The phone's tab bar (owner, 2026-12-16; design: the "Ugly News phone tab
// bar" canvas): a solid band in the reader's cobalt (plum in dark mode) docked to the bottom edge, with Feed,
// Follow, Saved and Settings. A yellow pill covers the active tab's icon and
// label and flows to the next one: it stretches like a drop, overshoots and
// settles. The band reaches under the home indicator; the screens above it
// end at its top edge, so nothing scrolls under it.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable } from 'ugly-app/client';
import { formatUnreadCount } from '../../shared/reader/marks';
import { color } from './theme';

export type PhoneTab = 'feed' | 'follow' | 'saved' | 'settings';

export const PHONE_TABS: readonly PhoneTab[] = [
  'feed',
  'follow',
  'saved',
  'settings',
];

const LABELS: Record<PhoneTab, string> = {
  feed: 'Feed',
  follow: 'Follow',
  saved: 'Saved',
  settings: 'Settings',
};

const ICONS: Record<PhoneTab, string> = {
  feed: 'M4 5h16M4 12h16M4 19h10',
  follow: 'M12 8v8M8 12h8M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18',
  saved: 'M7 3h10v18l-5-4l-5 4z',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
};

/** Tab bar height above the home indicator. */
export const TAB_BAR_HEIGHT = 64;

/**
 * A badge's text: the count up to 999, then 999+ (feedback 2026-12-17: a
 * cap at 99+ hid how much was left). Nothing for 0 or unknown.
 */
export function badgeText(n: number | null | undefined): string | null {
  if (n === null || n === undefined || n <= 0) return null;
  return formatUnreadCount(n);
}

const STYLE = `
.ptb-pill{transition:transform .5s cubic-bezier(.3,1.5,.45,1)}
.ptb-pill.ptb-moving{animation:ptb-flow .55s ease-out}
@keyframes ptb-flow{from{scale:1 1}25%{scale:1.4 .78}55%{scale:.9 1.08}78%{scale:1.04 .97}to{scale:1 1}}
[data-reader-tabbar] button:active .ptb-icon{transform:scale(.86)}
.ptb-icon{transition:transform .18s}
@media (prefers-reduced-motion: reduce){.ptb-pill{transition:none}.ptb-pill.ptb-moving{animation:none}}
`;

export function PhoneTabBar({
  active,
  onSelect,
  badges,
}: {
  active: PhoneTab;
  /** Called for every tap, the active tab's too (Feed opens its menu). */
  onSelect: (tab: PhoneTab) => void;
  badges?: Partial<Record<PhoneTab, number | null>>;
}): React.ReactElement {
  const at = PHONE_TABS.indexOf(active);
  // The flow plays on a change of tab, not on the first paint.
  const [moving, setMoving] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setMoving(true);
    const t = setTimeout(() => {
      setMoving(false);
    }, 600);
    return () => {
      clearTimeout(t);
      setMoving(false);
    };
  }, [at]);

  return (
    <nav
      aria-label="Reader"
      data-reader-tabbar={active}
      style={{
        flex: 'none',
        background: color('bg'),
        paddingBottom: 'var(--safe-area-inset-bottom)',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
        fontFamily: 'var(--reader-sans)',
      }}
    >
      <style>{STYLE}</style>
      <div
        style={{
          position: 'relative',
          display: 'flex',
          height: TAB_BAR_HEIGHT,
        }}
      >
        <div
          aria-hidden="true"
          className={moving ? 'ptb-pill ptb-moving' : 'ptb-pill'}
          style={{
            position: 'absolute',
            top: 6,
            left: 0,
            width: `${100 / PHONE_TABS.length}%`,
            height: TAB_BAR_HEIGHT - 12,
            padding: '0 6px',
            boxSizing: 'border-box',
            transform: `translateX(${at * 100}%)`,
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              display: 'block',
              width: '100%',
              height: '100%',
              borderRadius: 14,
              background: color('on'),
            }}
          />
        </div>
        {PHONE_TABS.map((tab) => {
          const on = tab === active;
          const badge = badgeText(badges?.[tab]);
          return (
            <Pressable
              key={tab}
              as="button"
              data-id={`tab-${tab}`}
              aria-current={on ? 'page' : undefined}
              aria-label={badge ? `${LABELS[tab]}, ${badge}` : LABELS[tab]}
              onPress={() => {
                onSelect(tab);
              }}
              style={{
                position: 'relative',
                flex: 1,
                minWidth: 0,
                height: TAB_BAR_HEIGHT,
                border: 0,
                padding: 0,
                background: 'none',
                font: 'inherit',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                color: on ? color('onInk') : color('soft'),
                transition: 'color 0.25s',
                cursor: 'pointer',
              }}
            >
              <span
                className="ptb-icon"
                style={{
                  position: 'relative',
                  display: 'grid',
                  placeItems: 'center',
                  width: 64,
                  height: 26,
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={ICONS[tab]} />
                </svg>
                {badge && (
                  <span
                    aria-hidden="true"
                    data-tab-badge={tab}
                    style={{
                      position: 'absolute',
                      top: -5,
                      left: 36,
                      minWidth: 18,
                      height: 18,
                      padding: '0 5px',
                      boxSizing: 'border-box',
                      borderRadius: 9,
                      background: color('ink'),
                      color: color('bg'),
                      fontSize: 11,
                      fontWeight: 800,
                      lineHeight: '18px',
                      textAlign: 'center',
                    }}
                  >
                    {badge}
                  </span>
                )}
              </span>
              <span style={{ fontSize: 12, fontWeight: 800 }}>
                {LABELS[tab]}
              </span>
            </Pressable>
          );
        })}
      </div>
    </nav>
  );
}
