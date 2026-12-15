import { describe, expect, it } from 'vitest';
import {
  barShare,
  loadShare,
  loadStage,
} from '../../../client/reader/PageLoading';

describe('the page-loading bar', () => {
  it('moves quickly at first, keeps moving, and never reaches 90 %', () => {
    expect(loadShare(0)).toBe(0);
    expect(loadShare(1000)).toBeGreaterThan(0.2);
    let last = 0;
    for (const ms of [500, 2000, 5000, 10_000, 25_000]) {
      const share = loadShare(ms);
      expect(share).toBeGreaterThan(last);
      expect(share).toBeLessThan(0.9);
      last = share;
    }
  });

  it('names a stage for the time so far', () => {
    expect(loadStage(0)).toBe('Opening the page…');
    expect(loadStage(2000)).toBe('Loading the story…');
    expect(loadStage(6000)).toBe('Pulling out the text…');
    expect(loadStage(20_000)).toBe('This site is slow. Still loading…');
  });
});

describe('the bar with real progress from Studio', () => {
  it('follows the real load when it is ahead of the clock, never falls behind', () => {
    expect(barShare(500, 0.6)).toBeCloseTo(0.57);
    expect(barShare(20_000, 0.1)).toBe(loadShare(20_000));
    expect(barShare(500, undefined)).toBe(loadShare(500));
    expect(barShare(500, 1)).toBeLessThan(1);
  });

  it('says the text is being pulled out once the page has loaded', () => {
    expect(loadStage(300, 1)).toBe('Pulling out the text…');
  });
});
