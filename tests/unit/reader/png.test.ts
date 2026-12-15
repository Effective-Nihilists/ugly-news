import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePng } from '../../../server/reader/png';

// Fixtures: a 7x5 red-to-blue gradient fading to transparent, converted by ImageMagick
// to each PNG colour type and depth; each `.rgba` is `magick <file> -depth 8 rgba:-`.
const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe('decodePng', () => {
  const cases = [
    ['png-rgba8', 8, 6],
    ['png-rgb8', 8, 2],
    ['png-palette8', 8, 3],
    ['png-palette4', 4, 3],
    ['png-gray8', 8, 0],
    ['png-gray1', 1, 0],
    ['png-graya8', 8, 4],
    ['png-rgba16', 16, 6],
  ] as const;

  for (const [name, depth, colorType] of cases) {
    it(`decodes ${name} (depth ${depth}, colour type ${colorType}) to RGBA`, async () => {
      const bytes = fixture(`${name}.png`);
      expect([bytes[24], bytes[25]]).toEqual([depth, colorType]);
      const img = await decodePng(bytes);
      expect([img.width, img.height]).toEqual([7, 5]);
      expect([...img.data]).toEqual([...fixture(`${name}.rgba`)]);
    });
  }

  it('refuses interlaced PNGs', async () => {
    await expect(decodePng(fixture('png-interlaced.png'))).rejects.toThrow(
      /interlaced/,
    );
  });

  it('refuses bytes that are not a PNG or are cut short', async () => {
    await expect(
      decodePng(new TextEncoder().encode('<html>')),
    ).rejects.toThrow();
    await expect(
      decodePng(fixture('png-rgba8.png').slice(0, 60)),
    ).rejects.toThrow();
  });
});
