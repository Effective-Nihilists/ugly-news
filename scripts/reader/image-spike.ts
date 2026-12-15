/**
 * Picture conversion spike (Task 2 of the simple-reader plan).
 *
 * Fetches the lead picture of ~40 recent stories from the catalog plus a few very
 * large photos, then runs convertPicture with the real WASM codec inside workerd
 * (Miniflare), one fresh isolate per picture, and prints per picture: source bytes
 * and pixels, output bytes, ms, and the WASM linear memory of every codec instance
 * after each step. A last run pushes every picture through one isolate, because
 * WASM memory never shrinks: it shows how much dropped instances' memory waits on GC.
 *
 * Run: node_modules/.bin/tsx scripts/reader/image-spike.ts [outDir]
 * Comic outputs are written to outDir (default: a tmp dir) to look at by eye.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { z } from 'zod';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = resolve(process.argv[2] ?? join(tmpdir(), 'image-spike'));
const bundleDir = join(outDir, 'worker');
mkdirSync(bundleDir, { recursive: true });

const UA = 'Mozilla/5.0 (compatible; reader-image-spike/1.0)';
const MB = 1024 * 1024;

// ── The worker: wraps wasmCodec() so each step records time and WASM memory. ──
const workerSource = `
import { convertPicture, MAX_PIXELS } from './server/reader/codec.ts';
import { wasmCodec } from './server/reader/codec-wasm.ts';
import jpegDec from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm';
import webpDec from '@jsquash/webp/codec/dec/webp_dec.wasm';
import webpEnc from '@jsquash/webp/codec/enc/webp_enc_simd.wasm';

// Every WASM instance the codec makes, held weakly so tracking does not keep it alive.
const names = new Map([[jpegDec, 'jpegDec'], [webpDec, 'webpDec'], [webpEnc, 'webpEnc']]);
let all = [];
let current = [];
const OrigInstance = WebAssembly.Instance;
WebAssembly.Instance = function (module, imports) {
  const instance = new OrigInstance(module, imports);
  const mem = Object.values(instance.exports).find((e) => e instanceof WebAssembly.Memory);
  const entry = { name: names.get(module) ?? 'unknown', ref: mem ? new WeakRef(mem) : null };
  all.push(entry);
  current.push(entry);
  return instance;
};
WebAssembly.Instance.prototype = OrigInstance.prototype;

const bytesOf = (e) => e.ref?.deref()?.buffer.byteLength ?? 0;
function memory(list) {
  const m = {};
  for (const e of list) m[e.name] = (m[e.name] ?? 0) + bytesOf(e);
  return m;
}
const sum = (m) => Object.values(m).reduce((a, b) => a + b, 0);

async function measured(steps) {
  const codec = await wasmCodec();
  const step = async (name, fn) => {
    const t = Date.now();
    const r = await fn();
    const mem = memory(current);
    steps.push({ step: name, ms: Date.now() - t, mem, sum: sum(mem) });
    return r;
  };
  return {
    decode: (b, type) => step('decode', () => codec.decode(b, type)),
    resize: (img, w, h) => step('resize', () => codec.resize(img, w, h)),
    encodeWebp: (img, q) => step('encode', () => codec.encodeWebp(img, q)),
  };
}

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const steps = [];
    if (url.searchParams.get('gc') === '1' && typeof globalThis.gc === 'function') globalThis.gc();
    current = [];
    all = all.filter((e) => e.ref?.deref() !== undefined);
    const codec = await measured(steps);
    let result = await convertPicture(codec, bytes, { maxWidth: 1200, quality: Number(url.searchParams.get('q') ?? 75) });
    let forced = false;
    // Over the limit: still measure what decoding it would cost, to set the limit.
    if (result.kind === 'reject' && result.reason === 'too-large' && url.searchParams.get('force') === '1') {
      forced = true;
      let img = await codec.decode(bytes, url.searchParams.get('type'));
      if (img.width > 1200) img = await codec.resize(img, 1200, Math.max(1, Math.round(img.height * 1200 / img.width)));
      const out = await codec.encodeWebp(img, 75);
      result = { kind: 'webp', bytes: out, width: img.width, height: img.height };
    }
    return Response.json({
      maxPixels: MAX_PIXELS,
      forced,
      kind: result.kind,
      reason: result.kind === 'reject' ? result.reason : null,
      width: result.kind === 'reject' ? null : result.width,
      height: result.kind === 'reject' ? null : result.height,
      outBytes: result.kind === 'webp' ? result.bytes.length : null,
      out: result.kind === 'webp' && url.searchParams.get('keep') === '1' ? b64(result.bytes) : null,
      steps,
      memory: memory(current),
      isolate: sum(memory(all)),
      isolateInstances: all.filter((e) => e.ref?.deref() !== undefined).length,
    });
  },
};
`;

async function bundleWorker(): Promise<string> {
  const outfile = join(bundleDir, 'worker.js');
  await build({
    stdin: {
      contents: workerSource,
      resolveDir: repo,
      loader: 'js',
      sourcefile: 'spike-worker.js',
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'import'],
    outfile,
    logLevel: 'warning',
    plugins: [
      {
        name: 'wasm-modules',
        setup(b) {
          b.onResolve({ filter: /\.wasm$/ }, async (args) => {
            if (args.pluginData === 'inner') return undefined;
            const found = await b.resolve(args.path, {
              resolveDir: args.resolveDir,
              kind: args.kind,
              pluginData: 'inner',
            });
            const name = basename(found.path);
            copyFileSync(found.path, join(bundleDir, name));
            return { path: `./${name}`, external: true };
          });
        },
      },
    ],
  });
  return outfile;
}

// ── Picking pictures ──

interface Source {
  label: string;
  url: string;
  comic?: boolean;
}

const decodeEntities = (s: string): string =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'");

/** The lead picture of an RSS/Atom item: media tags and enclosures first, else the first <img>. */
function leadPicture(item: string): string | null {
  const media = [
    ...item.matchAll(/<media:(?:content|thumbnail)[^>]*?url="([^"]+)"[^>]*>/g),
  ].map((m) => m[1]);
  const enclosure = /<enclosure[^>]*?url="([^"]+)"[^>]*type="image/.exec(
    item,
  )?.[1];
  const html = decodeEntities(item);
  const img = /<img[^>]*?src=["']([^"']+)["']/.exec(html)?.[1];
  const pick = media.find((u) => u !== undefined) ?? enclosure ?? img ?? null;
  return pick ? decodeEntities(pick) : null;
}

async function text(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

async function feedPictures(feed: string, take: number): Promise<string[]> {
  const xml = await text(feed);
  if (!xml) return [];
  const items = xml.split(/<item[\s>]|<entry[\s>]/).slice(1);
  const urls: string[] = [];
  for (const item of items) {
    const u = leadPicture(item);
    if (u?.startsWith('http') && !urls.includes(u)) urls.push(u);
    if (urls.length >= take) break;
  }
  return urls;
}

const CatalogSchema = z.object({
  groups: z.array(
    z.object({
      name: z.string(),
      sites: z.array(z.object({ name: z.string(), feed: z.string() })),
    }),
  ),
});

/** Sites to sample, with how many stories each. Comics first: they are the legibility check. */
const PICKS: [string, number, boolean][] = [
  ['xkcd', 2, true],
  ['SMBC', 2, true],
  ['Questionable Content', 1, true],
  ['Penny Arcade', 1, true],
  ['Wondermark', 1, true],
  ['Uncrate', 3, false],
  ['Bring a Trailer', 3, false],
  ['NPR News', 2, false],
  ['BBC Top Stories', 1, false],
  ['New York Times', 2, false],
  ['The Verge', 2, false],
  ['Ars Technica', 1, false],
  ['NASA', 2, false],
  ['Colossal', 2, false],
  ['PetaPixel', 2, false],
  ['DPReview', 1, false],
  ['Silodrome', 2, false],
  ['Bike EXIF', 1, false],
  ['Dezeen', 1, false],
  ['Hodinkee', 1, false],
  ['Smitten Kitchen', 1, false],
  ['Atlas Obscura', 1, false],
  ['Yanko Design', 1, false],
  ['Space.com', 1, false],
];

/** Very large originals (20+ MP), from Wikimedia Commons, to find where memory runs out. */
const LARGE: Source[] = [
  {
    label: 'large ~12MP',
    url: 'https://upload.wikimedia.org/wikipedia/commons/3/3f/Fronalpstock_big.jpg',
  },
  {
    label: 'large ~24MP',
    url: 'https://upload.wikimedia.org/wikipedia/commons/a/a8/Tour_Eiffel_Wikimedia_Commons.jpg',
  },
  {
    label: 'large ~20MP',
    url: 'https://upload.wikimedia.org/wikipedia/commons/e/e6/Paris_Night.jpg',
  },
];

async function largeFromCommons(): Promise<Source[]> {
  // Featured pictures with their sizes; keep a spread from 12 to 50 MP.
  const api =
    'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=categorymembers' +
    '&gcmtitle=Category:Featured_pictures_on_Wikimedia_Commons&gcmtype=file&gcmlimit=200' +
    '&prop=imageinfo&iiprop=url|size|mime';
  const body = await text(api);
  if (!body) return [];
  const Schema = z.object({
    query: z.object({
      pages: z.record(
        z.string(),
        z.object({
          imageinfo: z
            .array(
              z.object({
                url: z.string(),
                width: z.number(),
                height: z.number(),
                mime: z.string(),
                size: z.number(),
              }),
            )
            .optional(),
        }),
      ),
    }),
  });
  const parsed = Schema.safeParse(JSON.parse(body));
  if (!parsed.success) return [];
  const all = Object.values(parsed.data.query.pages)
    .flatMap((p) => p.imageinfo ?? [])
    .filter((i) => i.mime === 'image/jpeg' && i.size < 40 * MB);
  const out: Source[] = [];
  for (const target of [12, 16, 20, 24, 30, 40]) {
    const hit = all.find(
      (i) =>
        Math.abs((i.width * i.height) / 1e6 - target) < target * 0.08 &&
        !out.some((o) => o.url === i.url),
    );
    if (hit)
      out.push({
        label: `commons ${((hit.width * hit.height) / 1e6).toFixed(1)}MP`,
        url: hit.url,
      });
  }
  return out;
}

async function pickSources(): Promise<Source[]> {
  const catalog = CatalogSchema.parse(
    JSON.parse(
      readFileSync(
        join(repo, 'docs/superpowers/specs/2026-12-14-reader-catalog.json'),
        'utf8',
      ),
    ),
  );
  const sites = new Map(
    catalog.groups.flatMap((g) =>
      g.sites.map((s) => [s.name, s.feed] as const),
    ),
  );
  const lists = await Promise.all(
    PICKS.map(async ([name, take, comic]) => {
      const feed = sites.get(name);
      if (!feed) return [];
      const urls = await feedPictures(feed, take);
      return urls.map((url, i) => ({ label: `${name} ${i + 1}`, url, comic }));
    }),
  );
  const commons = await largeFromCommons();
  return [...lists.flat(), ...(commons.length > 0 ? commons : LARGE)];
}

async function download(url: string): Promise<Uint8Array | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      if (res.status !== 429 && res.status < 500) return null;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 5_000 * (attempt + 1)));
  }
  return null;
}

// ── Running ──

const StepSchema = z.object({
  step: z.string(),
  ms: z.number(),
  mem: z.record(z.string(), z.number()),
  sum: z.number(),
});
const ResultSchema = z.object({
  maxPixels: z.number(),
  forced: z.boolean(),
  kind: z.string(),
  reason: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  outBytes: z.number().nullable(),
  out: z.string().nullable(),
  steps: z.array(StepSchema),
  memory: z.record(z.string(), z.number()),
  isolate: z.number(),
  isolateInstances: z.number(),
});
type Result = z.infer<typeof ResultSchema>;

function newMiniflare(scriptPath: string): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath,
    modulesRoot: bundleDir,
    modulesRules: [{ type: 'CompiledWasm', include: ['**/*.wasm'] }],
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['nodejs_compat'],
  });
}

async function convert(
  mf: Miniflare,
  bytes: Uint8Array,
  type: string,
  keep: boolean,
  force: boolean,
  gc = false,
): Promise<{ r: Result; ms: number }> {
  const t = performance.now();
  const query = `force=${force ? 1 : 0}&type=${type}&keep=${keep ? 1 : 0}&gc=${gc ? 1 : 0}`;
  const res = await mf.dispatchFetch(`http://spike/convert?${query}`, {
    method: 'POST',
    body: bytes,
  });
  const body = await res.text();
  const ms = performance.now() - t;
  if (!res.ok) throw new Error(`worker ${res.status}: ${body.slice(0, 500)}`);
  return { r: ResultSchema.parse(JSON.parse(body)), ms };
}

const fmtMB = (n: number): string => (n / MB).toFixed(1);

async function main(): Promise<void> {
  const scriptPath = await bundleWorker();
  const { imageSize } = await import('../../server/reader/imageSize');
  // The picked list is kept, so a rerun measures the same pictures.
  const SourcesSchema = z.array(
    z.object({
      label: z.string(),
      url: z.string(),
      comic: z.boolean().optional(),
    }),
  );
  const listFile = join(outDir, 'sources.json');
  let sources: Source[];
  try {
    sources = SourcesSchema.parse(JSON.parse(readFileSync(listFile, 'utf8')));
  } catch {
    sources = await pickSources();
    writeFileSync(listFile, JSON.stringify(sources, null, 2));
  }
  console.error(`picked ${sources.length} pictures`);

  const rows: string[] = [];
  const times: number[] = [];
  let worstSum = 0;
  const pictures: { label: string; bytes: Uint8Array; type: string }[] = [];
  rows.push(
    '| # | picture | type | source KB | pixels (MP) | result | out KB | worker ms | wall ms | peak WASM MB | WASM + JS est. MB | WASM by codec MB |',
  );
  rows.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  let worstTotal = 0;

  let n = 0;
  const cacheDir = join(outDir, 'sources');
  mkdirSync(cacheDir, { recursive: true });
  for (const src of sources) {
    const cached = join(cacheDir, src.label.replace(/[^a-z0-9]+/gi, '-'));
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(readFileSync(cached));
    } catch {
      bytes = await download(src.url);
      if (bytes) writeFileSync(cached, bytes);
    }
    if (!bytes) {
      console.error(`skip (download failed): ${src.label} ${src.url}`);
      continue;
    }
    const info = imageSize(bytes);
    const type = info?.type ?? 'unknown';
    n += 1;
    pictures.push({ label: src.label, bytes, type });
    const mf = newMiniflare(scriptPath);
    try {
      const { r, ms } = await convert(
        mf,
        bytes,
        type,
        src.comic === true,
        true,
      );
      const workerMs = r.steps.reduce((a, s) => a + s.ms, 0);
      const peak = Math.max(0, ...r.steps.map((s) => s.sum));
      worstSum = Math.max(worstSum, peak);
      // JS buffers alive at the peak: the source, the decoded RGBA copy and the resized copy.
      const decoded =
        info && info.type !== 'gif' && !info.animated
          ? info.width * info.height * 4
          : 0;
      const resized =
        r.width && r.height && decoded ? r.width * r.height * 4 : 0;
      const total =
        peak + bytes.length + decoded + (resized === decoded ? 0 : resized);
      if (r.kind === 'webp' && !r.forced)
        worstTotal = Math.max(worstTotal, total);
      if (r.kind === 'webp' && !r.forced)
        times.push(workerMs > 0 ? workerMs : ms);
      const per = Object.entries(r.memory)
        .map(([k, v]) => `${k} ${fmtMB(v)}`)
        .join(', ');
      const result = r.forced
        ? `forced webp (over MAX_PIXELS)`
        : r.kind === 'reject'
          ? `reject ${r.reason}`
          : r.kind;
      rows.push(
        `| ${n} | ${src.label} | ${type} | ${(bytes.length / 1024).toFixed(0)} | ${info ? `${info.width}x${info.height} (${((info.width * info.height) / 1e6).toFixed(1)})` : '-'} | ${result} | ${r.outBytes ? (r.outBytes / 1024).toFixed(0) : '-'} | ${workerMs} | ${ms.toFixed(0)} | ${fmtMB(peak)} | ${fmtMB(total)} | ${per} |`,
      );
      if (r.out) {
        const file = join(
          outDir,
          `${src.label.replace(/[^a-z0-9]+/gi, '-')}.webp`,
        );
        writeFileSync(file, Buffer.from(r.out, 'base64'));
        console.error(`saved ${file}`);
      }
      console.error(rows.at(-1));
    } catch (e) {
      rows.push(
        `| ${n} | ${src.label} | ${type} | ${(bytes.length / 1024).toFixed(0)} | - | error: ${String(e).slice(0, 80)} | | | | | |`,
      );
      console.error(rows.at(-1));
    } finally {
      await mf.dispose();
    }
  }

  // One isolate for everything, under the real limit. The codec drops each WASM instance
  // after use; this shows how much of that memory is still waiting on GC, without and
  // then with a forced full GC (workerd's --expose-gc) before each picture.
  const oneIsolate = async (
    gc: boolean,
  ): Promise<{ maxMB: number; instances: number }> => {
    if (gc) process.env.MINIFLARE_WORKERD_V8_FLAGS = '--expose-gc';
    else delete process.env.MINIFLARE_WORKERD_V8_FLAGS;
    const mf = newMiniflare(scriptPath);
    let maxBytes = 0;
    let instances = 0;
    try {
      for (const p of pictures) {
        if (p.type === 'unknown' || p.type === 'gif') continue;
        try {
          const { r } = await convert(mf, p.bytes, p.type, false, false, gc);
          maxBytes = Math.max(maxBytes, r.isolate);
          instances = Math.max(instances, r.isolateInstances);
        } catch (e) {
          console.error(
            `one-isolate run failed at ${p.label}: ${String(e).slice(0, 200)}`,
          );
        }
      }
    } finally {
      await mf.dispose();
    }
    return { maxMB: maxBytes / MB, instances };
  };
  const noGc = await oneIsolate(false);
  const withGc = await oneIsolate(true);

  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted.length
    ? (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0)
    : 0;
  console.log(rows.join('\n'));
  console.log(
    `\nconverted ${times.length}; median ${median} ms; worst ${sorted.at(-1) ?? 0} ms`,
  );
  console.log(
    `worst single-picture WASM sum (forced ones included): ${fmtMB(worstSum)} MB`,
  );
  console.log(
    `worst converted picture, WASM + JS buffers: ${fmtMB(worstTotal)} MB`,
  );
  console.log(
    `one isolate, all pictures in turn: at most ${noGc.maxMB.toFixed(1)} MB of WASM not yet collected (${noGc.instances} instances alive)`,
  );
  console.log(
    `same, with a full GC before each picture: at most ${withGc.maxMB.toFixed(1)} MB (${withGc.instances} instances alive)`,
  );
}

await main();
