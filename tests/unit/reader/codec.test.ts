import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  convertPicture,
  MAX_PIXELS,
  type ImageCodec,
} from '../../../server/reader/codec';

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** SOI plus a baseline SOF0 segment: enough for a header-only size read. */
function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ]);
}

function image(width: number, height: number): ImageData {
  return {
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
    colorSpace: 'srgb',
  };
}

const WEBP = new Uint8Array([1, 2, 3]);

/** A codec whose decode yields an image of the given size. */
function fakeCodec(decoded?: { width: number; height: number }) {
  const codec = {
    decode: vi.fn(
      (
        _bytes: Uint8Array,
        _type: 'jpeg' | 'png' | 'webp',
      ): Promise<ImageData> => {
        if (!decoded) throw new Error('decode must not be called');
        return Promise.resolve(image(decoded.width, decoded.height));
      },
    ),
    resize: vi.fn((_img: ImageData, width: number, height: number) =>
      Promise.resolve(image(width, height)),
    ),
    encodeWebp: vi.fn((_img: ImageData, _quality: number) =>
      Promise.resolve(WEBP),
    ),
  } satisfies ImageCodec;
  return codec;
}

const opts = { maxWidth: 1200, quality: 75 } as const;

describe('convertPicture', () => {
  it('rejects pictures over the pixel limit before decoding', async () => {
    const codec = fakeCodec();
    const r = await convertPicture(codec, jpegHeader(9000, 7000), opts);
    expect(r).toEqual({ kind: 'reject', reason: 'too-large' });
    expect(codec.decode).not.toHaveBeenCalled();
  });

  it('decodes a picture right at the pixel limit', async () => {
    const width = 4000;
    const height = Math.floor(MAX_PIXELS / width);
    const codec = fakeCodec({ width, height });
    const r = await convertPicture(codec, jpegHeader(width, height), opts);
    expect(r.kind).toBe('webp');
  });

  it('never upscales', async () => {
    const codec = fakeCodec({ width: 800, height: 600 });
    const r = await convertPicture(codec, jpegHeader(800, 600), opts);
    expect(codec.resize).not.toHaveBeenCalled();
    expect(codec.encodeWebp).toHaveBeenCalledWith(
      expect.objectContaining({ width: 800, height: 600 }),
      75,
    );
    expect(r).toEqual({ kind: 'webp', bytes: WEBP, width: 800, height: 600 });
  });

  it('scales to 1200 wide keeping the ratio', async () => {
    const codec = fakeCodec({ width: 2400, height: 1600 });
    const r = await convertPicture(codec, jpegHeader(2400, 1600), opts);
    expect(codec.decode).toHaveBeenCalledWith(expect.any(Uint8Array), 'jpeg');
    expect(codec.resize).toHaveBeenCalledWith(
      expect.objectContaining({ width: 2400 }),
      1200,
      800,
    );
    expect(r).toEqual({ kind: 'webp', bytes: WEBP, width: 1200, height: 800 });
  });

  it('keeps a very thin picture at least one pixel high', async () => {
    const codec = fakeCodec({ width: 12000, height: 4 });
    const r = await convertPicture(codec, jpegHeader(12000, 4), opts);
    expect(codec.resize).toHaveBeenCalledWith(expect.anything(), 1200, 1);
    expect(r).toMatchObject({ kind: 'webp', width: 1200, height: 1 });
  });

  it('keeps animated gifs as the original', async () => {
    const codec = fakeCodec();
    const r = await convertPicture(codec, fixture('animated.gif'), opts);
    expect(r).toEqual({ kind: 'original', width: 40, height: 30 });
    expect(codec.decode).not.toHaveBeenCalled();
  });

  it('keeps still gifs and animated webps as the original', async () => {
    const codec = fakeCodec();
    expect(await convertPicture(codec, fixture('still.gif'), opts)).toEqual({
      kind: 'original',
      width: 40,
      height: 30,
    });
    expect(await convertPicture(codec, fixture('animated.webp'), opts)).toEqual(
      {
        kind: 'original',
        width: 44,
        height: 33,
      },
    );
    expect(codec.decode).not.toHaveBeenCalled();
  });

  it('keeps an avif as the original: the codec cannot decode it', async () => {
    const codec = fakeCodec();
    expect(await convertPicture(codec, fixture('small.avif'), opts)).toEqual({
      kind: 'original',
      width: 40,
      height: 24,
    });
    expect(codec.decode).not.toHaveBeenCalled();
  });

  it('rejects bytes that are not a picture', async () => {
    const codec = fakeCodec();
    const r = await convertPicture(
      codec,
      new TextEncoder().encode('<html>'),
      opts,
    );
    expect(r).toEqual({ kind: 'reject', reason: 'unknown-type' });
    expect(codec.decode).not.toHaveBeenCalled();
  });

  it('reports a codec failure as decode-failed', async () => {
    const logged = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const codec = fakeCodec({ width: 30, height: 20 });
    codec.decode.mockRejectedValueOnce(new Error('corrupt'));
    expect(await convertPicture(codec, fixture('small.jpg'), opts)).toEqual({
      kind: 'reject',
      reason: 'decode-failed',
    });
    codec.encodeWebp.mockRejectedValueOnce(new Error('oom'));
    expect(await convertPicture(codec, fixture('small.jpg'), opts)).toEqual({
      kind: 'reject',
      reason: 'decode-failed',
    });
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it('passes the detected type to decode', async () => {
    const codec = fakeCodec({ width: 50, height: 40 });
    await convertPicture(codec, fixture('small.png'), opts);
    await convertPicture(codec, fixture('lossy.webp'), opts);
    expect(codec.decode.mock.calls.map((c) => c[1])).toEqual(['png', 'webp']);
  });
});
