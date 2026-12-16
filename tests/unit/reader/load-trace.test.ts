import { describe, expect, it } from 'vitest';
import { LoadTimeline } from '../../../client/reader/loadTrace';

describe('LoadTimeline', () => {
  it('says nothing happened when nothing was added', () => {
    expect(new LoadTimeline(0).text()).toBe('nothing');
  });

  it('stamps entries with ms since the start', () => {
    const t = new LoadTimeline(1000);
    t.add(1012.4, 'start h=659');
    t.add(1350, 'focus=div[carousel]');
    expect(t.text()).toBe('12:start h=659 350:focus=div[carousel]');
  });

  it('folds small scrolls into the last one logged', () => {
    const t = new LoadTimeline(0);
    t.scroll(10, 0);
    t.scroll(20, 5);
    t.scroll(30, 300);
    t.scroll(40, 659);
    t.scroll(50, 655);
    expect(t.text()).toBe('10:scroll=0 30:scroll=300 40:scroll=659');
  });

  it('keeps the first 40 entries and counts the rest', () => {
    const t = new LoadTimeline(0);
    for (let i = 0; i < 45; i++) t.add(i, `e${i}`);
    const text = t.text();
    expect(text.startsWith('0:e0 1:e1')).toBe(true);
    expect(text).toContain('39:e39');
    expect(text).not.toContain('e40');
    expect(text.endsWith('+5 more')).toBe(true);
  });
});
