export type ImageType = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif';

export interface ImageInfo {
  type: ImageType;
  width: number;
  height: number;
  animated: boolean;
}

/**
 * Reads a picture's type and size from its header bytes, without decoding it.
 * Returns null for anything that is not a JPEG, PNG, WebP, GIF or AVIF (an HTML
 * error page served as an image, a truncated file, an SVG).
 */
export function imageSize(bytes: Uint8Array): ImageInfo | null {
  const info = readHeader(bytes);
  if (!info || info.width < 1 || info.height < 1) return null;
  return info;
}

function readHeader(b: Uint8Array): ImageInfo | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return jpeg(b);
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return png(b);
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return webp(b);
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return gif(b);
  if (ascii(b, 4, 4) === 'ftyp') return avif(b);
  return null;
}

function startsWith(b: Uint8Array, prefix: number[]): boolean {
  return b.length >= prefix.length && prefix.every((v, i) => b[i] === v);
}

function ascii(b: Uint8Array, at: number, length: number): string {
  if (at + length > b.length) return '';
  return String.fromCharCode(...b.subarray(at, at + length));
}

function byte(b: Uint8Array, at: number): number {
  const v = b[at];
  if (v === undefined) throw new RangeError('truncated');
  return v;
}

const u16be = (b: Uint8Array, at: number): number =>
  (byte(b, at) << 8) | byte(b, at + 1);
const u16le = (b: Uint8Array, at: number): number =>
  byte(b, at) | (byte(b, at + 1) << 8);
const u24le = (b: Uint8Array, at: number): number =>
  u16le(b, at) | (byte(b, at + 2) << 16);
const u32be = (b: Uint8Array, at: number): number =>
  u16be(b, at) * 0x10000 + u16be(b, at + 2);
const u32le = (b: Uint8Array, at: number): number =>
  u16le(b, at) + u16le(b, at + 2) * 0x10000;

/** Wraps a parser so a read past the end means "not a picture" rather than a throw. */
function safely(parse: () => ImageInfo | null): ImageInfo | null {
  try {
    return parse();
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

function jpeg(b: Uint8Array): ImageInfo | null {
  return safely(() => {
    let at = 2;
    while (at < b.length) {
      if (byte(b, at) !== 0xff) return null;
      const marker = byte(b, at + 1);
      if (marker === 0xff) {
        at += 1; // fill byte
        continue;
      }
      // Standalone markers carry no length.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        at += 2;
        continue;
      }
      const length = u16be(b, at + 2);
      const isFrame =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (isFrame) {
        return {
          type: 'jpeg',
          height: u16be(b, at + 5),
          width: u16be(b, at + 7),
          animated: false,
        };
      }
      if (marker === 0xda || marker === 0xd9) return null; // image data before any frame header
      at += 2 + length;
    }
    return null;
  });
}

function png(b: Uint8Array): ImageInfo | null {
  return safely(() => {
    if (ascii(b, 12, 4) !== 'IHDR') return null;
    const width = u32be(b, 16);
    const height = u32be(b, 20);
    // An acTL chunk before the first IDAT marks an animated PNG.
    let animated = false;
    let at = 8;
    while (at + 8 <= b.length) {
      const type = ascii(b, at + 4, 4);
      if (type === 'acTL') animated = true;
      if (type === 'IDAT' || type === 'IEND') break;
      at += 12 + u32be(b, at);
    }
    return { type: 'png', width, height, animated };
  });
}

function webp(b: Uint8Array): ImageInfo | null {
  return safely(() => {
    const chunk = ascii(b, 12, 4);
    const data = 20;
    if (chunk === 'VP8 ') {
      // Lossy: a 3-byte frame tag, the start code 9d 01 2a, then 14-bit sizes.
      if (
        byte(b, data + 3) !== 0x9d ||
        byte(b, data + 4) !== 0x01 ||
        byte(b, data + 5) !== 0x2a
      )
        return null;
      return {
        type: 'webp',
        width: u16le(b, data + 6) & 0x3fff,
        height: u16le(b, data + 8) & 0x3fff,
        animated: false,
      };
    }
    if (chunk === 'VP8L') {
      if (byte(b, data) !== 0x2f) return null;
      const bits = u32le(b, data + 1);
      return {
        type: 'webp',
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
        animated: false,
      };
    }
    if (chunk === 'VP8X') {
      return {
        type: 'webp',
        width: u24le(b, data + 4) + 1,
        height: u24le(b, data + 7) + 1,
        animated: (byte(b, data) & 0x02) !== 0,
      };
    }
    return null;
  });
}

/** How far into an AVIF its size is looked for: the meta box comes first. */
const AVIF_HEADER_BYTES = 64 * 1024;

/**
 * An AVIF (an ISO media file with an avif/avis brand). Its size is in the
 * `ispe` properties; a grid picture has one per tile and one for the whole,
 * so the largest is the picture's. Some publishers (The Nation) serve AVIF
 * whatever the request accepts.
 */
function avif(b: Uint8Array): ImageInfo | null {
  return safely(() => {
    const ftypSize = u32be(b, 0);
    const brands: string[] = [ascii(b, 8, 4)];
    for (let at = 16; at + 4 <= Math.min(ftypSize, b.length); at += 4)
      brands.push(ascii(b, at, 4));
    const still = brands.includes('avif');
    const sequence = brands.includes('avis');
    if (!still && !sequence) return null;
    let width = 0;
    let height = 0;
    const end = Math.min(b.length, AVIF_HEADER_BYTES) - 16;
    for (let at = 4; at <= end; at++) {
      // 'ispe': a full box, version and flags, then 32-bit width and height.
      if (b[at] !== 0x69 || ascii(b, at, 4) !== 'ispe') continue;
      const w = u32be(b, at + 8);
      const h = u32be(b, at + 12);
      if (w * h > width * height) {
        width = w;
        height = h;
      }
    }
    if (width === 0) return null;
    return { type: 'avif', width, height, animated: sequence && !still };
  });
}

function gif(b: Uint8Array): ImageInfo | null {
  return safely(() => {
    const width = u16le(b, 6);
    const height = u16le(b, 8);
    return { type: 'gif', width, height, animated: gifFrames(b) > 1 };
  });
}

/** Counts image descriptors, stopping at two. A truncated file counts what it has. */
function gifFrames(b: Uint8Array): number {
  const skipSubBlocks = (from: number): number => {
    let at = from;
    for (let size = byte(b, at); size !== 0; size = byte(b, at)) at += size + 1;
    return at + 1;
  };
  const colorTable = (flags: number): number =>
    (flags & 0x80) !== 0 ? 3 * (1 << ((flags & 0x07) + 1)) : 0;

  let frames = 0;
  try {
    let at = 13 + colorTable(byte(b, 10));
    while (frames < 2) {
      const block = byte(b, at);
      if (block === 0x2c) {
        frames += 1;
        at += 10 + colorTable(byte(b, at + 9));
        at = skipSubBlocks(at + 1); // past the LZW minimum code size
      } else if (block === 0x21) {
        at = skipSubBlocks(at + 2);
      } else {
        break; // 0x3b trailer, or garbage
      }
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }
  return frames;
}
