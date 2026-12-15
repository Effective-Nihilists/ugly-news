import { describe, expect, it } from 'vitest';
import { downscale } from '../../../server/reader/downscale';

function image(width: number, height: number, pixels: number[][]): ImageData {
  return {
    data: new Uint8ClampedArray(pixels.flat()),
    width,
    height,
    colorSpace: 'srgb',
  };
}

function solid(width: number, height: number, rgba: number[]): ImageData {
  return image(
    width,
    height,
    Array.from({ length: width * height }, () => rgba),
  );
}

const pixels = (img: ImageData): number[][] =>
  Array.from({ length: img.width * img.height }, (_, i) => [
    ...img.data.subarray(i * 4, i * 4 + 4),
  ]);

describe('downscale', () => {
  it('averages whole blocks', () => {
    const src = image(4, 2, [
      [0, 0, 0, 255],
      [100, 0, 0, 255],
      [10, 10, 10, 255],
      [30, 30, 30, 255],
      [0, 100, 0, 255],
      [0, 0, 100, 255],
      [50, 50, 50, 255],
      [70, 70, 70, 255],
    ]);
    const out = downscale(src, 2, 1);
    expect([out.width, out.height]).toEqual([2, 1]);
    expect(pixels(out)).toEqual([
      [25, 25, 25, 255],
      [40, 40, 40, 255],
    ]);
  });

  it('weights pixels a box only partly covers', () => {
    // Out pixel 0 covers in pixel 0 fully and pixel 1 half: (0 + 0.5 * 90) / 1.5 = 30.
    const src = image(3, 1, [
      [0, 0, 0, 255],
      [90, 90, 90, 255],
      [180, 180, 180, 255],
    ]);
    expect(pixels(downscale(src, 2, 1))).toEqual([
      [30, 30, 30, 255],
      [150, 150, 150, 255],
    ]);
  });

  it('keeps a solid colour exact at an odd ratio', () => {
    const out = downscale(solid(1000, 701, [10, 200, 30, 255]), 333, 233);
    expect(out.data.length).toBe(333 * 233 * 4);
    expect(new Set(pixels(out).map((p) => p.join()))).toEqual(
      new Set(['10,200,30,255']),
    );
  });

  it('does not bleed the colour of transparent pixels', () => {
    const src = image(2, 1, [
      [255, 0, 0, 255],
      [0, 255, 0, 0],
    ]);
    expect(pixels(downscale(src, 1, 1))).toEqual([[255, 0, 0, 128]]);
  });

  it('returns the input when the target is not smaller', () => {
    const src = solid(4, 4, [1, 2, 3, 4]);
    expect(downscale(src, 4, 4)).toBe(src);
  });
});
