// One measured action with the UX inspector, shared by the reader specs: mark,
// act, let it settle, read the window, and hold it to expectClean's rules
// (CLS <= 0.1, no long tasks, at most 2 dropped frames, no keyboard coverage,
// no seams, no overlaps, no control stuck under the notch or home indicator).
//
// Two of expectClean's scans have no notion of what is on screen, so their
// entries are filtered first: the safe-area scan flags the Pager's neighbour
// pages (mounted one screen away) and story text below the fold that the
// reader scrolls to; the overlap scan flags every control under an open popup.
// Only off-screen controls, and controls under the popup, are dropped.
import { expect, type Locator, type Page } from '@playwright/test';
import {
  inspectMark,
  inspectRead,
  type DOMRectLike,
} from 'ugly-app/playwright';

export interface MeasureOptions {
  /** The viewport, to tell what is on screen. */
  view: { w: number; h: number };
  /** The simulated top inset (the notch), 0 on a computer. */
  insetTop: number;
  /** The open popup, if the action opens one. */
  popup?: () => Locator;
  /** A label for the log line. */
  label?: string;
  /**
   * Log long tasks instead of failing on them, for a known browser-only
   * frame. Give the reason; it is printed with the numbers. Only the computer
   * spec's real mouse-wheel turns use it (see reader-desktop.spec.ts).
   */
  longTasksKnown?: string;
}

export async function measure(
  page: Page,
  action: () => Promise<void>,
  { view, insetTop, popup, label = '', longTasksKnown }: MeasureOptions,
): Promise<void> {
  const onScreen = (r: DOMRectLike): boolean =>
    r.x < view.w && r.x + r.w > 0 && r.y < view.h && r.y + r.h > 0;
  const mark = await inspectMark(page);
  await action();
  // Let the page turn (400 ms) or the popup's slide-in (250 ms) finish.
  await page.waitForTimeout(700);
  const report = await inspectRead(page, mark);
  const layer = popup?.();
  // With a popup open, only the popup's own controls can overlap each other.
  const inPopup = layer
    ? new Set([
        `div[role=dialog]`,
        ...(
          await layer
            .locator('[data-id]')
            .evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))
        ).map((id) => `[data-id=${id}]`),
      ])
    : null;
  // A pager page is a container, not a control; and the menu button floats
  // over the page and its stories by design (owner, 2026-12-15).
  const isPage = (sel: string) =>
    sel === 'div[role=group]' || sel.startsWith('[data-id=open-menu-');
  const overlaps = report.overlaps.filter(
    (o) =>
      !isPage(o.a.selector) &&
      !isPage(o.b.selector) &&
      onScreen(o.a.rect) &&
      onScreen(o.b.rect) &&
      (!inPopup || (inPopup.has(o.a.selector) && inPopup.has(o.b.selector))),
  );
  // On screen and in the notch, or pinned where scrolling cannot free it.
  // A pager page runs up under the notch by design, with its stories padded
  // clear; full-screen it was exempt as an overlay, but above the phone's tab
  // bar (2026-12-16) it no longer spans the screen, so it is skipped here.
  const blocking = report.safeAreaViolations.filter(
    (v) =>
      !isPage(v.selector) &&
      onScreen(v.rect) &&
      (v.reachable === false || v.rect.y < insetTop),
  );
  const droppedFrames = report.animations.reduce(
    (n, a) => n + a.droppedFrames,
    0,
  );
  console.log(
    '[ux]',
    JSON.stringify({
      overlapsAll: report.overlaps.length,
      overlapsKept: overlaps.length,
      safeAreaAll: report.safeAreaViolations.length,
      safeAreaKept: blocking.length,
      seams: report.safeAreaSeams.length,
      cls: Number(report.cls.total.toFixed(3)),
      longTasks: report.longTasks.map((t) => Math.round(t.duration)),
      animations: report.animations.length,
      droppedFrames,
      coveredInputs: report.keyboard.coveredInputs.length,
    }),
    label,
    longTasksKnown && report.longTasks.length > 0
      ? `(long tasks logged, not failed: ${longTasksKnown})`
      : '',
  );
  expect(
    overlaps.map((o) => `${o.a.selector}<->${o.b.selector}`),
    'overlapping controls on screen',
  ).toEqual([]);
  expect(
    blocking.map((v) => `${v.selector}(${v.side})`),
    'controls under the notch or home indicator',
  ).toEqual([]);
  expect(report.safeAreaSeams, 'seams under the insets').toEqual([]);
  expect(report.cls.total, 'layout shift').toBeLessThanOrEqual(0.1);
  if (!longTasksKnown) expect(report.longTasks, 'long tasks').toEqual([]);
  expect(droppedFrames, 'dropped frames').toBeLessThanOrEqual(2);
  expect(report.keyboard.coveredInputs, 'inputs under the keyboard').toEqual(
    [],
  );
  expect(report.keyboard.focusedCovered, 'focused input covered').toBeNull();
}
