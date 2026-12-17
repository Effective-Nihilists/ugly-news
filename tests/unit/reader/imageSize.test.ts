import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { imageSize } from '../../../server/reader/imageSize';

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('imageSize', () => {
  it('reads jpeg, png, webp and gif sizes from header bytes', () => {
    expect(imageSize(fixture('small.jpg'))).toEqual({
      type: 'jpeg',
      width: 30,
      height: 20,
      animated: false,
    });
    expect(imageSize(fixture('small.png'))).toEqual({
      type: 'png',
      width: 50,
      height: 40,
      animated: false,
    });
    expect(imageSize(fixture('lossy.webp'))).toEqual({
      type: 'webp',
      width: 70,
      height: 60,
      animated: false,
    });
    expect(imageSize(fixture('lossless.webp'))).toEqual({
      type: 'webp',
      width: 71,
      height: 61,
      animated: false,
    });
    expect(imageSize(fixture('alpha.webp'))).toEqual({
      type: 'webp',
      width: 72,
      height: 62,
      animated: false,
    });
    expect(imageSize(fixture('still.gif'))).toEqual({
      type: 'gif',
      width: 40,
      height: 30,
      animated: false,
    });
  });

  it('reads an avif size from its ispe property', () => {
    expect(imageSize(fixture('small.avif'))).toEqual({
      type: 'avif',
      width: 40,
      height: 24,
      animated: false,
    });
    // Another ISO media file (an MP4) is not a picture.
    const mp4 = fixture('small.avif').slice();
    mp4.set(utf8('isom'), 8);
    mp4.set(utf8('mp41'), 16);
    mp4.set(utf8('mp42'), 20);
    mp4.set(utf8('mif1'), 24);
    mp4.set(utf8('miaf'), 28);
    expect(imageSize(mp4)).toBeNull();
  });

  it('flags an animated gif', () => {
    expect(imageSize(fixture('animated.gif'))).toEqual({
      type: 'gif',
      width: 40,
      height: 30,
      animated: true,
    });
  });

  it('flags an animated webp', () => {
    expect(imageSize(fixture('animated.webp'))).toEqual({
      type: 'webp',
      width: 44,
      height: 33,
      animated: true,
    });
  });

  it('returns null for html served as an image', () => {
    expect(imageSize(utf8('<html>'))).toBeNull();
  });

  it('returns null for empty and truncated bytes', () => {
    expect(imageSize(new Uint8Array())).toBeNull();
    expect(imageSize(fixture('small.jpg').slice(0, 20))).toBeNull();
    expect(imageSize(fixture('small.png').slice(0, 12))).toBeNull();
    expect(imageSize(fixture('lossy.webp').slice(0, 16))).toBeNull();
  });
});
