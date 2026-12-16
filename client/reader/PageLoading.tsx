// What the reader shows while Ugly Studio reads a story's page: a bar under the
// top bar that keeps moving, and a line that says what is happening. A Studio
// that reports progress moves the bar with the real load; otherwise, and in
// between, both follow the time since the read began: the bar eases toward
// 90 % (never stalls, never claims to be done) and fills when the story
// arrives. Owner, 2026-12-15: "more dynamic".
import React, { useEffect, useState } from 'react';
import { color } from './theme';

/** Share of the bar filled after `ms`: fast at first, then slower, below 0.9. */
export function loadShare(ms: number): number {
  return 0.9 * (1 - Math.exp(-ms / 3500));
}

/** The bar's share: the real progress where known, never behind the clock. */
export function barShare(ms: number, progress: number | undefined): number {
  const timed = loadShare(ms);
  return progress === undefined ? timed : Math.max(timed, progress * 0.95);
}

/** The line under the summary after `ms`; `progress` 1 means loaded. */
export function loadStage(ms: number, progress?: number): string {
  if (progress === 1) return 'Pulling out the text…';
  if (ms < 1500) return 'Opening the page…';
  if (ms < 4500) return 'Loading the story…';
  if (ms < 9000) return 'Pulling out the text…';
  return 'This site is slow. Still loading…';
}

/** Milliseconds since mount, updated a few times a second while `on`. */
export function useElapsed(on: boolean): number {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => {
      setNow(Date.now());
    }, 250);
    return () => {
      clearInterval(t);
    };
  }, [on]);
  return now - start;
}

/** The bar. Mount it per story (key) so each read starts from empty. */
export function PageLoadingBar({
  loading,
  progress,
  edge = 'top',
}: {
  loading: boolean;
  /** Which edge of the story it runs along: the bottom when the bar is there. */
  edge?: 'top' | 'bottom';
  /** 0..1 where Studio reports it. */
  progress?: number | undefined;
}): React.ReactElement | null {
  const ms = useElapsed(loading);
  const [gone, setGone] = useState(!loading);
  // Once the story is in, the bar fills, then fades away.
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(() => {
      setGone(true);
    }, 400);
    return () => {
      clearTimeout(t);
    };
  }, [loading]);
  if (gone) return null;
  const share = loading ? barShare(ms, progress) : 1;
  return (
    <div
      data-id="page-loading-bar"
      role="progressbar"
      aria-label="Loading the full story"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      style={{
        position: 'absolute',
        [edge]: 0,
        left: 0,
        right: 0,
        height: 3,
        zIndex: 1,
        pointerEvents: 'none',
        opacity: loading ? 1 : 0,
        transition: 'opacity 0.3s 0.15s',
      }}
    >
      <div
        className="reader-loading-bar"
        style={{
          height: '100%',
          width: `${share * 100}%`,
          background: color('on'),
          transition: 'width 0.25s linear',
        }}
      />
    </div>
  );
}

/** The line under the summary, naming the stage. */
export function PageLoadingNote({
  storyId,
  style,
  progress,
}: {
  storyId: string;
  style: React.CSSProperties;
  progress?: number | undefined;
}): React.ReactElement {
  const ms = useElapsed(true);
  return (
    <p
      data-id={`page-loading-${storyId}`}
      style={{ ...style, display: 'flex', alignItems: 'center', gap: 10 }}
      aria-live="polite"
    >
      <span className="reader-loading-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      {loadStage(ms, progress)}
    </p>
  );
}
