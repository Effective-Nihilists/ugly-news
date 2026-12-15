// The only file that imports .wasm: each import is a compiled WebAssembly.Module
// (a module part in the Workers build, an --import hook under `ugly-app dev`).
// Unit tests must not import this file; they test convertPicture with a fake codec.
//
// Memory, measured in workerd (scripts/reader/image-spike.ts): WASM memory only grows,
// and @jsquash's own decode()/encode() keep one instance per codec for the life of
// the isolate, so every picture would leave its high-water mark behind. Here each
// codec instance is made from the compiled module by a Pool, which drops any instance
// a large picture has grown. PNG and resizing are plain JS for the same reason (see
// png.ts and downscale.ts).
import mozjpegDec from '@jsquash/jpeg/codec/dec/mozjpeg_dec.js';
import jpegDecWasm from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm';
import webpDec from '@jsquash/webp/codec/dec/webp_dec.js';
import webpDecWasm from '@jsquash/webp/codec/dec/webp_dec.wasm';
// workerd and Node both have WASM SIMD; the SIMD glue must be paired with its own .wasm.
import webpEnc from '@jsquash/webp/codec/enc/webp_enc_simd.js';
import webpEncWasm from '@jsquash/webp/codec/enc/webp_enc_simd.wasm';
import { defaultOptions as webpDefaults } from '@jsquash/webp/meta';
import type { ImageCodec } from './codec';
import { downscale } from './downscale';
import { decodePng } from './png';

/**
 * An instance is kept for the next picture only while its memory is still near the
 * 16 MB it starts with. One a large picture has grown is dropped, so its memory is
 * freed by the next GC instead of staying for the life of the isolate. Small pictures,
 * most of them, then reuse one instance and leave nothing behind for the GC.
 */
const KEEP_BYTES = 24 * 1024 * 1024;

interface Pooled<T> {
  codec: T;
  memory: WebAssembly.Memory | null;
}

/** One idle instance per codec, per isolate; taken while in use, so calls never share one. */
class Pool<T> {
  private idle: Pooled<T> | null = null;

  constructor(
    private readonly module: WebAssembly.Module,
    private readonly factory: EmscriptenWasm.ModuleFactory<
      T & EmscriptenWasm.Module
    >,
  ) {}

  async use<R>(fn: (codec: T) => R): Promise<R> {
    const entry = this.idle ?? (await this.create());
    this.idle = null;
    const result = fn(entry.codec);
    if (entry.memory && entry.memory.buffer.byteLength <= KEEP_BYTES)
      this.idle = entry;
    return result;
  }

  private async create(): Promise<Pooled<T>> {
    const module = this.module;
    let memory: WebAssembly.Memory | null = null;
    const codec = await this.factory({
      noInitialRun: true,
      instantiateWasm: (imports, done) => {
        const instance = new WebAssembly.Instance(module, imports);
        memory =
          Object.values(instance.exports).find(
            (e) => e instanceof WebAssembly.Memory,
          ) ?? null;
        done(instance);
        return instance.exports;
      },
    });
    return { codec, memory };
  }
}

const jpegDecoders = new Pool(jpegDecWasm, mozjpegDec);
const webpDecoders = new Pool(webpDecWasm, webpDec);
const webpEncoders = new Pool(webpEncWasm, webpEnc);

/** The same bytes typed as ArrayBuffer-backed, which the codecs require; copies only if shared. */
function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
}

/** JPEGs are turned upright from their EXIF orientation, since the WebP carries no EXIF. */
export function wasmCodec(): Promise<ImageCodec> {
  return Promise.resolve({
    async decode(bytes, type) {
      if (type === 'png') return decodePng(owned(bytes));
      const decoded =
        type === 'jpeg'
          ? await jpegDecoders.use((d) => d.decode(owned(bytes), true))
          : await webpDecoders.use((d) => d.decode(owned(bytes)));
      if (!decoded) throw new Error(`${type} decode failed`);
      return decoded;
    },
    resize(img, width, height) {
      return Promise.resolve(downscale(img, width, height));
    },
    async encodeWebp(img, quality) {
      const encoded = await webpEncoders.use((e) =>
        e.encode(img.data, img.width, img.height, { ...webpDefaults, quality }),
      );
      if (!encoded) throw new Error('webp encode failed');
      return encoded;
    },
  });
}
