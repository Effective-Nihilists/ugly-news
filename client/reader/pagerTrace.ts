// Page-turn tracing for the computer reader. Feedback (2026-12-15): a
// two-finger trackpad scroll showed the next page, then the reader went back
// to the page before. These console lines travel with feedback reports (the
// last ~20 console lines are attached), so the next report says which input
// turned each page and whether the screen and the reader's page disagreed.
import { useCallback, useEffect, useRef, type RefObject } from 'react';

export interface WheelRecord {
  t: number;
  dy: number;
  mode: number;
  /** False when Chrome had already handed the gesture to native scrolling. */
  cancelable: boolean;
  /** Whether the pager cancelled it (read after the pager's own listener). */
  prevented: boolean;
}

/** How many wheel events are kept; a long trackpad fling is ~150. */
const KEEP = 300;

/**
 * The wheel input since `since`, in one short line: event count, span,
 * direction changes and the size of the deltas, e.g.
 * `wheel 42 ev/880ms dy+612 max+38 min-3 flips1 mode0 native0/0`, where
 * `native` counts events that could not be cancelled / were not cancelled.
 */
export function summarizeWheel(events: WheelRecord[], since: number): string {
  const ev = events.filter((e) => e.t >= since);
  if (ev.length === 0) return 'wheel none';
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  let flips = 0;
  let sign = 0;
  for (const e of ev) {
    sum += e.dy;
    max = Math.max(max, e.dy);
    min = Math.min(min, e.dy);
    const s = Math.sign(e.dy);
    if (s !== 0 && sign !== 0 && s !== sign) flips++;
    if (s !== 0) sign = s;
  }
  const span = ev[ev.length - 1]!.t - ev[0]!.t;
  const r = (n: number) => `${n >= 0 ? '+' : ''}${Math.round(n)}`;
  const modes = [...new Set(ev.map((e) => e.mode))].join(',');
  const uncancelable = ev.filter((e) => !e.cancelable).length;
  const unprevented = ev.filter((e) => !e.prevented).length;
  return `wheel ${ev.length} ev/${Math.round(span)}ms dy${r(sum)} max${r(max)} min${r(min)} flips${flips} mode${modes} native${uncancelable}/${unprevented}`;
}

/**
 * Logs every page turn with the wheel input behind it, every change in the
 * page count, and any moment the scroller comes to rest on a different page
 * than the reader's index. Returns `onTurn(from, to)` for onIndexChange.
 */
export function usePagerTrace(
  rootRef: RefObject<HTMLDivElement | null>,
  index: number,
  count: number,
): (from: number, to: number) => void {
  const wheel = useRef<WheelRecord[]>([]);
  const lastTurn = useRef(0);
  const indexRef = useRef(index);
  indexRef.current = index;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let restTimer: ReturnType<typeof setTimeout> | undefined;
    // Recorded as the event bubbles out of the reader, after the pager's
    // listener on its scroller has had its chance to cancel it.
    const onWheel = (e: WheelEvent) => {
      const list = wheel.current;
      list.push({
        t: e.timeStamp,
        dy: e.deltaY,
        mode: e.deltaMode,
        cancelable: e.cancelable,
        prevented: e.defaultPrevented,
      });
      if (list.length > KEEP) list.splice(0, list.length - KEEP);
    };
    // Rest position of the scroller, checked against the reader's index.
    const onScrollEnd = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el.clientHeight === 0) return;
      // The Pager's scroller: the scrolling element that holds its pages.
      if (!el.querySelector('[data-pager-page]')) return;
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return;
      // scrollend also fires on every frame of a turn's animation: judge the
      // position only once it has held still for 400 ms.
      const top = el.scrollTop;
      clearTimeout(restTimer);
      restTimer = setTimeout(() => {
        if (el.scrollTop !== top) return;
        const shown = Math.round(top / el.clientHeight);
        if (shown !== indexRef.current) {
          console.warn(
            `[reader/pager] rests on page ${shown} but index is ${indexRef.current}; ${summarizeWheel(wheel.current, performance.now() - 2400)}`,
          );
        }
      }, 400);
    };
    root.addEventListener('wheel', onWheel, { passive: true });
    root.addEventListener('scrollend', onScrollEnd, { capture: true });
    return () => {
      clearTimeout(restTimer);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('scrollend', onScrollEnd, { capture: true });
    };
  }, [rootRef]);

  const prevCount = useRef(count);
  useEffect(() => {
    if (prevCount.current !== count) {
      console.log(
        `[reader/pager] pages ${prevCount.current}->${count} at index ${indexRef.current}`,
      );
      prevCount.current = count;
    }
  }, [count]);

  return useCallback((from: number, to: number) => {
    const now = performance.now();
    const since = Math.max(lastTurn.current, now - 2000);
    lastTurn.current = now;
    console.log(
      `[reader/pager] turn ${from}->${to}; ${summarizeWheel(wheel.current, since)}`,
    );
  }, []);
}
