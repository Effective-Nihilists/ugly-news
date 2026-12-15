import { describe, expect, it } from 'vitest';
import {
  darkColors,
  lightColors,
  themeCss,
} from '../../../client/reader/theme';

describe('reader theme', () => {
  it('uses the plan colors, dark ones only under prefers-color-scheme', () => {
    expect(lightColors.bg).toBe('#1d3bea');
    expect(darkColors.bg).toBe('#2a1538');
    const [light, dark] = themeCss().split(
      '@media (prefers-color-scheme: dark)',
    );
    expect(light).toContain('--reader-bg: #1d3bea;');
    expect(light).toContain('--reader-onInk: #101b5c;');
    expect(dark).toContain('--reader-bg: #2a1538;');
    expect(dark).toContain('--reader-on: #ff9fb8;');
    expect(light).toContain("'Schibsted Grotesk'");
    expect(light).toContain('Literata');
  });
});
