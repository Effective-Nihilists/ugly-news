import { describe, expect, it } from 'vitest';
import { cleanAddress } from '../../../shared/reader/address';
import { sanitizeHtml } from '../../../server/reader/sanitize';

describe('cleanAddress', () => {
  it('takes one pair of wrapping quotes off', () => {
    expect(cleanAddress(" 'https://cdn.example/a.jpg' ")).toBe(
      'https://cdn.example/a.jpg',
    );
    expect(cleanAddress('"/a.jpg"')).toBe('/a.jpg');
  });
  it('leaves plain and partly quoted addresses alone', () => {
    expect(cleanAddress('https://cdn.example/a.jpg')).toBe(
      'https://cdn.example/a.jpg',
    );
    expect(cleanAddress("https://x.example/it's.jpg")).toBe(
      "https://x.example/it's.jpg",
    );
  });
  it('rejects empty and template addresses', () => {
    expect(cleanAddress("''")).toBeNull();
    expect(cleanAddress('{{::og.image}}')).toBeNull();
  });
});

describe('sanitizeHtml with a quoted picture address', () => {
  it('resolves the address inside the quotes, not against the page', () => {
    const out = sanitizeHtml(
      `<p>Text</p><img src="'https://cdn.example/big.jpg'">`,
      'https://shop.example/big-book/',
    );
    expect(out).toContain('https://cdn.example/big.jpg');
    expect(out).not.toContain('shop.example');
  });
});
