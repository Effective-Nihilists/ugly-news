import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { imageSize } from '../../../server/reader/imageSize';
import { MAX_PIXELS } from '../../../server/reader/codec';
import { decodePng } from '../../../server/reader/png';

// Fixtures: a 7x5 red-to-blue gradient fading to transparent, converted by ImageMagick
// to each PNG colour type and depth; each `.rgba` is `magick <file> -depth 8 rgba:-`.
/** A PNG chunk; decodePng does not check CRCs, so they are left as zero. */
function chunk(type: string, data: number[]): number[] {
  const n = data.length;
  return [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].concat(
    [...type].map((c) => c.charCodeAt(0)),
    data,
    [0, 0, 0, 0],
  );
}

const be32 = (n: number): number[] => [
  n >>> 24,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
];
const ihdr = (width: number, height: number): number[] =>
  chunk('IHDR', [...be32(width), ...be32(height), 8, 6, 0, 0, 0]);

/** Signature, the given chunks, an empty zlib stream as IDAT, then IEND. */
function craftedPng(...chunks: number[][]): Uint8Array<ArrayBuffer> {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const idat = chunk('IDAT', [0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]);
  return new Uint8Array([
    ...signature,
    ...chunks.flat(),
    ...idat,
    ...chunk('IEND', []),
  ]);
}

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

  it('refuses a second IHDR that would get a huge picture past the size check', async () => {
    const bytes = craftedPng(ihdr(100, 100), ihdr(20000, 5000));
    expect(imageSize(bytes)).toMatchObject({ width: 100, height: 100 });
    await expect(decodePng(bytes)).rejects.toThrow(/IHDR/);
  });

  it('refuses an IHDR that is not the first chunk', async () => {
    const bytes = craftedPng(chunk('tEXt', [0x61, 0, 0x62]), ihdr(10, 10));
    await expect(decodePng(bytes)).rejects.toThrow(/IHDR/);
  });

  it('refuses a picture over MAX_PIXELS before allocating it', async () => {
    await expect(decodePng(craftedPng(ihdr(20000, 5000)))).rejects.toThrow(
      /too large/,
    );
    expect(20000 * 5000).toBeGreaterThan(MAX_PIXELS);
  });
});
