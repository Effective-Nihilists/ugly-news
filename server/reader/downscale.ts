/**
 * Shrinks a picture by area averaging: each output pixel is the mean of the source
 * pixels its box covers, weighted by how much of each it covers. Colour is averaged
 * with alpha as the weight, so transparent pixels do not bleed into their neighbours.
 *
 * Plain JS on purpose: the @jsquash/resize WASM holds 9 to 44 bytes a source pixel in
 * memory that never shrinks (300 MB for a 12 MP photo), while this needs only the
 * output plus two rows of floats. Downscaling only; a target that is not smaller
 * returns the input.
 */
export function downscale(
  img: ImageData,
  width: number,
  height: number,
): ImageData {
  if (width >= img.width && height >= img.height) return img;
  const src = img.data;
  const sx = img.width / width;
  const sy = img.height / height;
  const xs = boxes(img.width, width, sx);

  const row = new Float64Array(width * 4); // one source row, shrunk horizontally
  const acc = new Float64Array(width * 4); // the output row being summed
  const out = new Uint8ClampedArray(width * height * 4);

  for (let oy = 0; oy < height; oy++) {
    acc.fill(0);
    const y0 = oy * sy;
    const y1 = y0 + sy;
    for (let iy = Math.floor(y0); iy < y1 && iy < img.height; iy++) {
      const wy = Math.min(y1, iy + 1) - Math.max(y0, iy);
      shrinkRow(src, iy * img.width * 4, xs, row);
      for (let i = 0; i < row.length; i++)
        acc[i] = (acc[i] ?? 0) + wy * (row[i] ?? 0);
    }
    const area = sx * sy;
    for (let ox = 0; ox < width; ox++) {
      const i = ox * 4;
      const alpha = acc[i + 3] ?? 0;
      const o = (oy * width + ox) * 4;
      out[o + 3] = Math.round(alpha / area);
      if (alpha > 0) {
        out[o] = Math.round((acc[i] ?? 0) / alpha);
        out[o + 1] = Math.round((acc[i + 1] ?? 0) / alpha);
        out[o + 2] = Math.round((acc[i + 2] ?? 0) / alpha);
      }
    }
  }
  return { data: out, width, height, colorSpace: img.colorSpace };
}

/** For each output column, the source columns it covers and how much of each. */
interface Boxes {
  start: Int32Array;
  count: Int32Array;
  weights: Float64Array; // `count` weights per column, laid out from `offset`
  offset: Int32Array;
}

function boxes(srcSize: number, size: number, scale: number): Boxes {
  const start = new Int32Array(size);
  const count = new Int32Array(size);
  const offset = new Int32Array(size);
  const weights: number[] = [];
  for (let o = 0; o < size; o++) {
    const x0 = o * scale;
    const x1 = x0 + scale;
    start[o] = Math.floor(x0);
    offset[o] = weights.length;
    for (let x = Math.floor(x0); x < x1 && x < srcSize; x++)
      weights.push(Math.min(x1, x + 1) - Math.max(x0, x));
    count[o] = weights.length - (offset[o] ?? 0);
  }
  return { start, count, weights: Float64Array.from(weights), offset };
}

/** Sums one source row into `row`: alpha-weighted colour, then alpha, per output column. */
function shrinkRow(
  src: Uint8ClampedArray,
  rowStart: number,
  xs: Boxes,
  row: Float64Array,
): void {
  for (let ox = 0; ox < xs.start.length; ox++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    const first = xs.start[ox] ?? 0;
    const offset = xs.offset[ox] ?? 0;
    const n = xs.count[ox] ?? 0;
    for (let k = 0; k < n; k++) {
      const p = rowStart + (first + k) * 4;
      const wa = (xs.weights[offset + k] ?? 0) * (src[p + 3] ?? 0);
      r += wa * (src[p] ?? 0);
      g += wa * (src[p + 1] ?? 0);
      b += wa * (src[p + 2] ?? 0);
      a += wa;
    }
    const i = ox * 4;
    row[i] = r;
    row[i + 1] = g;
    row[i + 2] = b;
    row[i + 3] = a;
  }
}
