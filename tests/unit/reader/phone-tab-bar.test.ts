import { describe, expect, it } from 'vitest';
import { badgeText } from '../../../client/reader/PhoneTabBar';

describe('tab badges', () => {
  it('shows counts, caps them at 99+, and hides none or zero', () => {
    expect(badgeText(4)).toBe('4');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
    expect(badgeText(1280)).toBe('99+');
    expect(badgeText(0)).toBeNull();
    expect(badgeText(null)).toBeNull();
    expect(badgeText(undefined)).toBeNull();
  });
});
