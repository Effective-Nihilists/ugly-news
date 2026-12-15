import { describe, expect, it } from 'vitest';
import { loadShare, loadStage } from '../../../client/reader/PageLoading';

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
