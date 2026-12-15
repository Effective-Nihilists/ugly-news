/**
 * A streaming PNG decoder to 8-bit RGBA, built on the platform's DecompressionStream.
 *
 * Instead of @jsquash/png: its WASM keeps about 10 bytes a pixel for the life of
 * the isolate (120 MB after one 12 MP PNG), while this holds only the output and two
 * rows, all in JS memory that is freed after use. Interlaced (Adam7) PNGs are rare in
 * feeds and are refused; the caller falls back to the publisher's picture.
 */

import { MAX_PIXELS } from './codec';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

interface Header {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  channels: number;
}

function u32(b: Uint8Array, at: number): number {
  if (at + 4 > b.length) throw new Error('PNG is cut short');
  return (
    (((b[at] ?? 0) << 24) |
      ((b[at + 1] ?? 0) << 16) |
      ((b[at + 2] ?? 0) << 8) |
      (b[at + 3] ?? 0)) >>>
    0
  );
}

function chunkType(b: Uint8Array, at: number): string {
  return String.fromCharCode(
    b[at] ?? 0,
    b[at + 1] ?? 0,
    b[at + 2] ?? 0,
    b[at + 3] ?? 0,
  );
}

export async function decodePng(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<ImageData> {
  if (!SIGNATURE.every((v, i) => bytes[i] === v)) throw new Error('not a PNG');

  let header: Header | null = null;
  let palette: Uint8Array = new Uint8Array(0);
  let transparency: Uint8Array = new Uint8Array(0);
  const idat: Uint8Array<ArrayBuffer>[] = [];
  let at = 8;
  let ended = false;
  while (!ended) {
    const length = u32(bytes, at);
    const type = chunkType(bytes, at + 4);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (data.length !== length) throw new Error('PNG is cut short');
    if (type === 'IHDR') {
      // Only the first chunk may be IHDR: imageSize checked that one against
      // MAX_PIXELS, and a later one must not swap in other dimensions.
      if (at !== 8)
        throw new Error('PNG has an IHDR that is not the first chunk');
      const colorType = data[9] ?? -1;
      const channels = CHANNELS[colorType];
      if (channels === undefined)
        throw new Error(`PNG colour type ${colorType}`);
      if (data[12] !== 0) throw new Error('interlaced PNG not supported');
      header = {
        width: u32(data, 0),
        height: u32(data, 4),
        depth: data[8] ?? 0,
        colorType,
        channels,
      };
    } else if (at === 8) {
      throw new Error('PNG does not start with IHDR');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') ended = true;
    at += 12 + length;
  }
  if (!header || idat.length === 0) throw new Error('PNG has no image data');
  if (header.width * header.height > MAX_PIXELS)
    throw new Error('PNG is too large');
  return inflateRows(header, idat, palette, transparency);
}

async function inflateRows(
  h: Header,
  idat: Uint8Array<ArrayBuffer>[],
  palette: Uint8Array,
  transparency: Uint8Array,
): Promise<ImageData> {
  const bitsPerPixel = h.channels * h.depth;
  const stride = Math.ceil((h.width * bitsPerPixel) / 8);
  const pixelBytes = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8ClampedArray(h.width * h.height * 4);
  const toRgba = rowConverter(h, palette, transparency);

  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride + 1); // filter byte, then the row
  let filled = 0;
  let y = 0;

  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const chunk of idat) controller.enqueue(chunk);
      controller.close();
    },
  });
  const reader = input
    .pipeThrough(new DecompressionStream('deflate'))
    .getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let i = 0;
    while (i < value.length && y < h.height) {
      const take = Math.min(value.length - i, cur.length - filled);
      cur.set(value.subarray(i, i + take), filled);
      filled += take;
      i += take;
      if (filled === cur.length) {
        const row = unfilter(cur, prev, pixelBytes);
        toRgba(row, out, y * h.width * 4);
        prev = row.slice();
        cur = new Uint8Array(stride + 1);
        filled = 0;
        y += 1;
      }
    }
  }
  if (y < h.height) throw new Error('PNG is cut short');
  return { data: out, width: h.width, height: h.height, colorSpace: 'srgb' };
}

/** Undoes the row filter in place and returns the row without its filter byte. */
function unfilter(cur: Uint8Array, prev: Uint8Array, bpp: number): Uint8Array {
  const filter = cur[0];
  const row = cur.subarray(1);
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? (row[i - bpp] ?? 0) : 0;
    const b = prev[i] ?? 0;
    const c = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
    let add: number;
    if (filter === 0) add = 0;
    else if (filter === 1) add = a;
    else if (filter === 2) add = b;
    else if (filter === 3) add = (a + b) >> 1;
    else if (filter === 4) add = paeth(a, b, c);
    else throw new Error(`PNG filter ${String(filter)}`);
    row[i] = ((row[i] ?? 0) + add) & 0xff;
  }
  return row;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

type RowConverter = (
  row: Uint8Array,
  out: Uint8ClampedArray,
  at: number,
) => void;

function rowConverter(
  h: Header,
  palette: Uint8Array,
  trns: Uint8Array,
): RowConverter {
  const { width, depth, colorType, channels } = h;
  const max = (1 << depth) - 1;
  /** Sample `s` of a row, at full precision. */
  const sample = (row: Uint8Array, s: number): number => {
    if (depth === 8) return row[s] ?? 0;
    if (depth === 16) return ((row[2 * s] ?? 0) << 8) | (row[2 * s + 1] ?? 0);
    const bit = s * depth;
    return ((row[bit >> 3] ?? 0) >> (8 - depth - (bit & 7))) & max;
  };
  const to8 = (v: number): number =>
    depth === 16
      ? Math.round(v / 257)
      : depth === 8
        ? v
        : Math.round((v * 255) / max);
  const transparentKey =
    trns.length >= 2
      ? Array.from({ length: trns.length >> 1 }, (_, i) => u16(trns, 2 * i))
      : null;

  return (row, out, at) => {
    for (let x = 0; x < width; x++) {
      const o = at + x * 4;
      if (colorType === 3) {
        const index = sample(row, x);
        out[o] = palette[index * 3] ?? 0;
        out[o + 1] = palette[index * 3 + 1] ?? 0;
        out[o + 2] = palette[index * 3 + 2] ?? 0;
        out[o + 3] = trns[index] ?? 255;
        continue;
      }
      const first = x * channels;
      if (colorType === 0 || colorType === 4) {
        const g = sample(row, first);
        out[o] = out[o + 1] = out[o + 2] = to8(g);
        out[o + 3] =
          colorType === 4
            ? to8(sample(row, first + 1))
            : transparentKey?.[0] === g
              ? 0
              : 255;
      } else {
        const r = sample(row, first);
        const g = sample(row, first + 1);
        const b = sample(row, first + 2);
        out[o] = to8(r);
        out[o + 1] = to8(g);
        out[o + 2] = to8(b);
        const keyed =
          transparentKey?.[0] === r &&
          transparentKey[1] === g &&
          transparentKey[2] === b;
        out[o + 3] =
          colorType === 6 ? to8(sample(row, first + 3)) : keyed ? 0 : 255;
      }
    }
  };
}

function u16(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}
