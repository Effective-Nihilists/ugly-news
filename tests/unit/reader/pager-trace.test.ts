import { describe, expect, it } from 'vitest';
import { summarizeWheel } from '../../../client/reader/pagerTrace';

describe('summarizeWheel', () => {
  it('sums a trackpad fling since the given time and counts direction flips', () => {
    const ok = { mode: 0, cancelable: true, prevented: true };
    const ev = [
      { t: 0, dy: 99, ...ok },
      { t: 100, dy: 10, ...ok },
      { t: 116, dy: 30, ...ok, cancelable: false, prevented: false },
      { t: 132, dy: -3, ...ok, prevented: false },
      { t: 900, dy: 6, ...ok },
    ];
    expect(summarizeWheel(ev, 100)).toBe(
      'wheel 4 ev/800ms dy+43 max+30 min-3 flips2 mode0 native1/2',
    );
  });

  it('says none when there was no wheel input', () => {
    expect(summarizeWheel([], 0)).toBe('wheel none');
  });
});
