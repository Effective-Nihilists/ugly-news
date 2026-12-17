import { imageSize } from './imageSize';

/** The decode/resize/encode steps, kept behind an interface so tests never load WASM. */
export interface ImageCodec {
  decode(bytes: Uint8Array, type: 'jpeg' | 'png' | 'webp'): Promise<ImageData>;
  resize(img: ImageData, width: number, height: number): Promise<ImageData>;
  encodeWebp(img: ImageData, quality: number): Promise<Uint8Array>;
}

/**
 * Largest source picture we decode, in pixels. Measured in workerd (Task 2 spike):
 * a conversion holds about 4.3 to 5 bytes a source pixel in the decoder's WASM memory,
 * 4 more for the decoded copy in JS, plus a 16 MB encoder, so 9 MP peaks near 100 MB
 * of a Worker's 128 MB. Larger pictures fall back to the publisher's address.
 */
export const MAX_PIXELS = 9_000_000;

export type ConvertResult =
  | { kind: 'webp'; bytes: Uint8Array; width: number; height: number }
  | { kind: 'original'; width: number; height: number }
  | { kind: 'reject'; reason: 'unknown-type' | 'too-large' | 'decode-failed' };

/**
 * Turns a fetched lead picture into a WebP at most `maxWidth` wide (never upscaled).
 * GIFs, AVIFs and animated pictures stay as they are. The header is read first, so a
 * picture over MAX_PIXELS is rejected without ever being decoded.
 */
export async function convertPicture(
  codec: ImageCodec,
  bytes: Uint8Array,
  opts: { maxWidth: 1200; quality: number },
): Promise<ConvertResult> {
  const info = imageSize(bytes);
  if (!info) return { kind: 'reject', reason: 'unknown-type' };
  // The codec has no AVIF decoder: an AVIF is shown from the publisher, as
  // phones and browsers read it (feedback 2026-12-17: every picture from The
  // Nation failed, leaving its stories blank, once the Images cap was spent).
  if (info.type === 'gif' || info.type === 'avif' || info.animated)
    return { kind: 'original', width: info.width, height: info.height };
  if (info.width * info.height > MAX_PIXELS)
    return { kind: 'reject', reason: 'too-large' };

  try {
    let img = await codec.decode(bytes, info.type);
    if (img.width > opts.maxWidth) {
      const height = Math.max(
        1,
        Math.round((img.height * opts.maxWidth) / img.width),
      );
      img = await codec.resize(img, opts.maxWidth, height);
    }
    const webp = await codec.encodeWebp(img, opts.quality);
    return { kind: 'webp', bytes: webp, width: img.width, height: img.height };
  } catch (e) {
    console.error('convertPicture failed', e);
    return { kind: 'reject', reason: 'decode-failed' };
  }
}
