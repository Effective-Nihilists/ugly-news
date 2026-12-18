import { describe, expect, it, vi } from 'vitest';
import {
  signInAfterPaint,
  type SignInEnv,
} from '../../../client/reader/signIn';

function env(deferrable: boolean): SignInEnv & { run: () => void } {
  const queue: (() => void)[] = [];
  return {
    deferrable,
    frame: (fn) => queue.push(fn),
    later: (fn) => queue.push(fn),
    run: () => {
      while (queue.length) queue.shift()!();
    },
  };
}

describe('signInAfterPaint', () => {
  it('opens the popup after the next frame where a popup may wait', () => {
    const start = vi.fn();
    const e = env(true);
    signInAfterPaint(start, e);
    expect(start).not.toHaveBeenCalled();
    e.run();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('opens it at once in WebKit, which blocks a late popup', () => {
    const start = vi.fn();
    signInAfterPaint(start, env(false));
    expect(start).toHaveBeenCalledTimes(1);
  });
});
