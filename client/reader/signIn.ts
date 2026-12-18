// Sign-in from a tap, without holding the tap's frame.
//
// startUglyBotLogin opens the ugly.bot popup with window.open, and the page
// cannot paint until the browser has made that window: 80-400 ms on a fast
// Mac, 4.4 s in one loaded browser (perf, 2026-12-17: tap view-read signed
// out, whose DOM was only 174 nodes). So the tap paints first and the popup
// opens on the next task.
//
// Only where a popup may open after the tap: Chromium and Firefox allow it for
// five seconds after a tap (navigator.userActivation). WebKit (Safari, and
// every browser on iOS, which all have GestureEvent) blocks a popup opened
// outside the tap's own handler, so there it still opens at once.
import { startUglyBotLogin } from 'ugly-app/client';

export interface SignInEnv {
  /** True where a popup may still open a moment after the tap. */
  deferrable: boolean;
  frame: (fn: () => void) => void;
  later: (fn: () => void) => void;
}

function browserEnv(): SignInEnv {
  const w = typeof window === 'undefined' ? undefined : window;
  return {
    deferrable:
      w !== undefined &&
      typeof navigator !== 'undefined' &&
      'userActivation' in navigator &&
      !('GestureEvent' in w),
    frame: (fn) => {
      requestAnimationFrame(fn);
    },
    later: (fn) => {
      setTimeout(fn, 0);
    },
  };
}

/** Start ugly.bot sign-in after the tap's next paint, where that is safe. */
export function signInAfterPaint(
  start: () => void = startUglyBotLogin,
  env: SignInEnv = browserEnv(),
): void {
  if (!env.deferrable) {
    start();
    return;
  }
  // A task after the frame: the frame paints, then the window opens.
  env.frame(() => {
    env.later(start);
  });
}
