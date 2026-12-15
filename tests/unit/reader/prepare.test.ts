import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdapter,
  createTypedDB,
  type ImagesAdapter,
  type SqliteExec,
} from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../../shared/collections';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ImageCodec } from '../../../server/reader/codec';
import type { ReaderDb } from '../../../server/reader/db';
import type { SafeFetchResult } from '../../../server/reader/safeFetch';
import {
  IMAGES_DAILY_CAP,
  takeImagesConversion,
} from '../../../server/reader/imagesCap';
import {
  PREPARE_JOB_CONCURRENCY,
  PREPARE_RETRY_MS,
  prepareStories,
  prepareStory,
  readerPrepare,
  type PrepareDeps,
  type PrepareStoryDeps,
} from '../../../server/reader/prepare';

interface SyncDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

const NOW = Date.UTC(2026, 11, 14, 12);
const USER = 'user-1';
const PIC = 'https://pics.example/lead.jpg';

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

let db: ReaderDb;

function story(
  siteId: string,
  n: number,
  extra: Partial<ReaderStory> = {},
): ReaderStory {
  return {
    _id: `${siteId}_${n}`,
    siteId,
    guidHash: `g${n}`,
    urlHash: `${siteId}-u${n}`,
    url: `https://${siteId}.example/${n}`,
    title: `${siteId} story ${n}`,
    author: null,
    publishedAt: NOW - n,
    firstSeenAt: NOW - n,
    feedHtml: '<p>short</p>',
    feedFullText: false,
    imageSrc: PIC,
    imageKey: null,
    imageW: null,
    imageH: null,
    imageState: 'todo',
    articleHtml: null,
    articleState: 'todo',
    prepareAt: null,
    ...dbDefaults(),
    ...extra,
  };
}

async function put(...stories: ReaderStory[]): Promise<void> {
  for (const s of stories) await db.setDoc(collections.readerStory, s);
}

async function get(id: string): Promise<ReaderStory> {
  const s = await db.getDoc(collections.readerStory, id);
  if (!s) throw new Error(`no story ${id}`);
  return s;
}

beforeEach(() => {
  const file = new DatabaseSync(':memory:');
  const sql: SqliteExec = {
    all: <T>(q: string, params: readonly unknown[] = []) =>
      Promise.resolve(file.prepare(q).all(...params) as T[]),
    run: (q: string, params: readonly unknown[] = []) => {
      file.prepare(q).run(...params);
      return Promise.resolve();
    },
  };
  createAdapter().sqlite = sql;
  db = createTypedDB(collections);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── readerPrepare ───────────────────────────────────────────────────────────

function prepareDeps(now = NOW) {
  const enqueue = vi.fn((_storyIds: string[]) => Promise.resolve());
  const deps: PrepareDeps = {
    db,
    now,
    imageUrl: (key) => `https://cdn.test/${key}`,
    enqueue,
  };
  return { deps, enqueue };
}

describe('readerPrepare', () => {
  it('unknown story ids are skipped', async () => {
    await put(story('the-verge', 1));
    const { deps, enqueue } = prepareDeps();
    const r = await readerPrepare(deps, USER, ['nope_1', 'the-verge_1']);
    expect(r.states.map((s) => s.id)).toEqual(['the-verge_1']);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(['the-verge_1']);
  });

  it('queues one job for every story that needs work', async () => {
    await put(
      story('the-verge', 1),
      story('the-verge', 2),
      story('the-verge', 3, {
        imageState: 'ready',
        imageKey: 'reader/img/the-verge_3.webp',
        articleState: 'feed',
      }),
    );
    const { deps, enqueue } = prepareDeps();
    await readerPrepare(deps, USER, [
      'the-verge_1',
      'the-verge_2',
      'the-verge_3',
    ]);
    expect(enqueue.mock.calls).toEqual([[['the-verge_1', 'the-verge_2']]]);
  });

  it('marks todo work pending with prepareAt and reports it', async () => {
    await put(story('the-verge', 1));
    const { deps } = prepareDeps();
    const r = await readerPrepare(deps, USER, ['the-verge_1']);
    expect(r.states[0]).toEqual({
      id: 'the-verge_1',
      imageState: 'pending',
      image: { src: PIC, w: null, h: null },
      articleState: 'pending',
    });
    const s = await get('the-verge_1');
    expect(s.imageState).toBe('pending');
    expect(s.articleState).toBe('pending');
    expect(s.prepareAt).toBe(NOW);
  });

  it('does not enqueue twice for a story already pending under 2 minutes', async () => {
    await put(story('the-verge', 1));
    const first = prepareDeps();
    await readerPrepare(first.deps, USER, ['the-verge_1']);
    const again = prepareDeps(NOW + PREPARE_RETRY_MS - 1);
    await readerPrepare(again.deps, USER, ['the-verge_1']);
    expect(again.enqueue).not.toHaveBeenCalled();

    const late = prepareDeps(NOW + PREPARE_RETRY_MS + 1);
    await readerPrepare(late.deps, USER, ['the-verge_1']);
    expect(late.enqueue).toHaveBeenCalledTimes(1);
    expect((await get('the-verge_1')).prepareAt).toBe(
      NOW + PREPARE_RETRY_MS + 1,
    );
  });

  it('only signed-in callers queue article work', async () => {
    await put(
      story('the-verge', 1),
      story('the-verge', 2, { imageState: 'none', imageSrc: null }),
    );
    const out = prepareDeps();
    const r = await readerPrepare(out.deps, null, [
      'the-verge_1',
      'the-verge_2',
    ]);
    // The picture is shared by everyone, so a signed-out caller queues it…
    expect(out.enqueue.mock.calls).toEqual([[['the-verge_1']]]);
    expect((await get('the-verge_1')).imageState).toBe('pending');
    // …but never article work.
    expect((await get('the-verge_1')).articleState).toBe('todo');
    expect((await get('the-verge_2')).articleState).toBe('todo');
    expect(r.states.map((s) => s.articleState)).toEqual(['todo', 'todo']);

    const signedIn = prepareDeps();
    await readerPrepare(signedIn.deps, USER, ['the-verge_2']);
    expect(signedIn.enqueue.mock.calls).toEqual([[['the-verge_2']]]);
    expect((await get('the-verge_2')).articleState).toBe('pending');
  });

  it('returns our stored copy for a ready picture and queues nothing', async () => {
    await put(
      story('the-verge', 1, {
        imageState: 'ready',
        imageKey: 'reader/img/the-verge_1.webp',
        imageW: 1200,
        imageH: 800,
        articleState: 'feed',
      }),
    );
    const { deps, enqueue } = prepareDeps();
    const r = await readerPrepare(deps, USER, ['the-verge_1']);
    expect(enqueue).not.toHaveBeenCalled();
    expect(r.states[0]).toEqual({
      id: 'the-verge_1',
      imageState: 'ready',
      image: {
        src: 'https://cdn.test/reader/img/the-verge_1.webp',
        w: 1200,
        h: 800,
      },
      articleState: 'feed',
    });
  });

  it('a failed enqueue leaves the story pending for the retry', async () => {
    await put(story('the-verge', 1));
    const { deps } = prepareDeps();
    deps.enqueue = () => Promise.reject(new Error('queue down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await readerPrepare(deps, USER, ['the-verge_1']);
    expect(r.states[0]?.imageState).toBe('pending');
  });
});

describe('readerPrepare: pictures in the call', () => {
  /** Request deps that can do pictures now, through a fake Images binding. */
  function withPictures(
    images: ImagesAdapter | undefined = fakeImages(),
    allow = true,
  ) {
    const p = prepareDeps();
    const t = storyDeps(response(fixture('small.jpg')), images);
    const { codec: _codec, ...picture } = t.deps;
    p.deps.picture = { ...picture, allowImages: () => Promise.resolve(allow) };
    return { ...p, put: t.put, fetcher: t.fetcher };
  }

  it('resizes the picture during the call and returns it ready', async () => {
    await put(story('the-verge', 1));
    const t = withPictures();
    const r = await readerPrepare(t.deps, null, ['the-verge_1']);
    expect(t.enqueue).not.toHaveBeenCalled();
    expect(t.put).toHaveBeenCalledTimes(1);
    const s = await get('the-verge_1');
    expect(s.imageState).toBe('ready');
    expect(r.states[0]).toEqual({
      id: 'the-verge_1',
      imageState: 'ready',
      image: { src: `https://cdn.test/${s.imageKey}`, w: 1200, h: 900 },
      articleState: 'todo',
    });
  });

  it('a signed-in call does the picture now and queues only the article', async () => {
    await put(story('the-verge', 1));
    const t = withPictures();
    const r = await readerPrepare(t.deps, USER, ['the-verge_1']);
    expect(t.enqueue.mock.calls).toEqual([[['the-verge_1']]]);
    expect(r.states[0]?.imageState).toBe('ready');
    expect(r.states[0]?.articleState).toBe('pending');
  });

  it('over the daily Images cap the picture goes to the job', async () => {
    await put(story('the-verge', 1));
    const t = withPictures(fakeImages(), false);
    const r = await readerPrepare(t.deps, null, ['the-verge_1']);
    expect(t.enqueue.mock.calls).toEqual([[['the-verge_1']]]);
    expect(r.states[0]?.imageState).toBe('pending');
    expect((await get('the-verge_1')).imageState).toBe('pending');
  });

  it('without the binding (Node dev) the picture goes to the job unfetched', async () => {
    await put(story('the-verge', 1));
    const t = withPictures();
    t.deps.picture!.images = undefined;
    await readerPrepare(t.deps, null, ['the-verge_1']);
    expect(t.fetcher).not.toHaveBeenCalled();
    expect(t.enqueue.mock.calls).toEqual([[['the-verge_1']]]);
  });

  it('a binding failure hands the picture to the job', async () => {
    await put(story('the-verge', 1));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = withPictures(
      fakeImages(() => Promise.reject(new Error('9422'))),
    );
    const r = await readerPrepare(t.deps, null, ['the-verge_1']);
    expect(t.enqueue.mock.calls).toEqual([[['the-verge_1']]]);
    expect(r.states[0]?.imageState).toBe('pending');
  });

  it('a dead picture is marked failed in the call, with no job', async () => {
    await put(story('the-verge', 1));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = withPictures();
    t.deps.picture!.fetcher = () =>
      Promise.resolve(response(new Uint8Array(), 403));
    const r = await readerPrepare(t.deps, null, ['the-verge_1']);
    expect(t.enqueue).not.toHaveBeenCalled();
    expect(r.states[0]?.imageState).toBe('failed');
  });
});

// ─── prepareStory ────────────────────────────────────────────────────────────

function image(width: number, height: number): ImageData {
  return {
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
    colorSpace: 'srgb',
  };
}

function fakeCodec() {
  const codec = {
    decode: vi.fn(() => Promise.resolve(image(40, 30))),
    resize: vi.fn((_img: ImageData, w: number, h: number) =>
      Promise.resolve(image(w, h)),
    ),
    encodeWebp: vi.fn(() => Promise.resolve(new Uint8Array([9, 9, 9]))),
  } satisfies ImageCodec;
  const factory = vi.fn(() => Promise.resolve<ImageCodec>(codec));
  return { codec, factory };
}

function response(
  bytes: Uint8Array,
  status = 200,
  type = 'image/jpeg',
): SafeFetchResult {
  return {
    status,
    url: PIC,
    headers: new Headers({ 'content-type': type }),
    bytes,
  };
}

function storyDeps(
  picture: SafeFetchResult,
  images?: ImagesAdapter,
): {
  deps: PrepareStoryDeps;
  put: ReturnType<typeof vi.fn>;
  codec: ReturnType<typeof fakeCodec>;
  fetcher: ReturnType<typeof vi.fn>;
} {
  const codec = fakeCodec();
  const putFn = vi.fn(() => Promise.resolve('url'));
  const fetcher = vi.fn((_url: string, _o: { maxBytes: number }) =>
    Promise.resolve(picture),
  );
  return {
    deps: {
      images,
      allowImages: () => Promise.resolve(true),
      codec: codec.factory,
      fetcher,
      storage: { put: putFn },
    },
    put: putFn,
    codec,
    fetcher,
  };
}

function fakeImages(
  toWebp: ImagesAdapter['toWebp'] = () =>
    Promise.resolve({ bytes: new Uint8Array([7]), width: 1200, height: 900 }),
) {
  return {
    info: vi.fn(() =>
      Promise.resolve({ width: 4000, height: 3000, format: 'image/jpeg' }),
    ),
    toWebp: vi.fn(toWebp),
  };
}

/** Picture work only: the article is already done. */
const pictureOnly = { imageState: 'pending', articleState: 'feed' } as const;

describe('prepareStory: pictures', () => {
  it('stores a webp in R2 and sets imageKey, imageW, imageH', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const t = storyDeps(response(fixture('small.jpg')));
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(t.put).toHaveBeenCalledWith(
      'public',
      'reader/img/2026-12-14/the-verge_1.webp',
      new Uint8Array([9, 9, 9]),
      'image/webp',
    );
    const s = await get('the-verge_1');
    expect(s.imageState).toBe('ready');
    expect(s.imageKey).toBe('reader/img/2026-12-14/the-verge_1.webp');
    expect(s.imageW).toBe(40);
    expect(s.imageH).toBe(30);
    expect(t.fetcher.mock.calls[0]?.[1].maxBytes).toBe(15 * 1024 * 1024);
  });

  it('uses the Images binding when present and never calls the codec', async () => {
    await put(
      story('the-verge', 1, pictureOnly),
      story('xkcd', 1, pictureOnly),
    );
    const images = fakeImages();
    const t = storyDeps(response(fixture('small.jpg')), images);
    await prepareStory(db, 'the-verge_1', t.deps);
    await prepareStory(db, 'xkcd_1', t.deps);
    expect(t.codec.factory).not.toHaveBeenCalled();
    expect(images.toWebp.mock.calls.map((c) => c[1])).toEqual([
      { maxWidth: 1200, quality: 75 },
      { maxWidth: 1200, quality: 90 }, // comics stay sharp
    ]);
    expect(t.put).toHaveBeenCalledWith(
      'public',
      'reader/img/2026-12-14/the-verge_1.webp',
      new Uint8Array([7]),
      'image/webp',
    );
    const s = await get('the-verge_1');
    expect(s).toMatchObject({
      imageState: 'ready',
      imageKey: 'reader/img/2026-12-14/the-verge_1.webp',
      imageW: 1200,
      imageH: 900,
    });
  });

  it('falls back to the codec when the binding throws (9422)', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const images = fakeImages(() =>
      Promise.reject(new Error('IMAGES_TRANSFORM_ERROR 9422: limit reached')),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = storyDeps(response(fixture('small.jpg')), images);
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(t.codec.factory).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('9422');
    expect(await get('the-verge_1')).toMatchObject({
      imageState: 'ready',
      imageKey: 'reader/img/2026-12-14/the-verge_1.webp',
    });
  });

  it("files the picture under the story's UTC publish date", async () => {
    await put(
      story('the-verge', 1, {
        ...pictureOnly,
        publishedAt: Date.UTC(2026, 10, 3, 23, 59),
      }),
    );
    const t = storyDeps(response(fixture('small.jpg')));
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(t.put.mock.calls[0]?.[1]).toBe(
      'reader/img/2026-11-03/the-verge_1.webp',
    );
  });

  it('an R2 put failure marks the picture failed without calling the codec', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const images = fakeImages();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = storyDeps(response(fixture('small.jpg')), images);
    t.put.mockRejectedValue(new Error('r2 down'));
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(images.toWebp).toHaveBeenCalledTimes(1);
    expect(t.codec.factory).not.toHaveBeenCalled();
    expect(await get('the-verge_1')).toMatchObject({
      imageState: 'failed',
      imageKey: null,
    });
  });

  it('a 403 picture marks the story failed so the client shows the text layout', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const t = storyDeps(response(new Uint8Array(0), 403, 'text/html'));
    await prepareStory(db, 'the-verge_1', t.deps);
    const s = await get('the-verge_1');
    expect(s.imageState).toBe('failed');
    expect(s.imageKey).toBeNull();
    expect(t.put).not.toHaveBeenCalled();
  });

  it('a fetch error marks the story failed', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const t = storyDeps(response(fixture('small.jpg')));
    t.deps.fetcher = () => Promise.reject(new Error('timeout'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await prepareStory(db, 'the-verge_1', t.deps);
    expect((await get('the-verge_1')).imageState).toBe('failed');
  });

  it('rejects pictures over the pixel limit before decoding', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const t = storyDeps(response(jpegHeader(4000, 3000)));
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(t.codec.codec.decode).not.toHaveBeenCalled();
    expect((await get('the-verge_1')).imageState).toBe('failed');
  });

  it('keeps animated gifs at the publisher address', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const images = fakeImages();
    const t = storyDeps(
      response(fixture('animated.gif'), 200, 'image/gif'),
      images,
    );
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(images.toWebp).not.toHaveBeenCalled();
    expect(images.info).not.toHaveBeenCalled();
    expect(t.codec.factory).not.toHaveBeenCalled();
    expect(t.put).not.toHaveBeenCalled();
    const s = await get('the-verge_1');
    expect(s.imageState).toBe('ready');
    expect(s.imageKey).toBeNull();
    expect(s.imageSrc).toBe(PIC);
    expect(s.imageW).toBeGreaterThan(0);
    expect(s.imageH).toBeGreaterThan(0);
  });

  it('leaves a story alone when nothing is pending, and skips unknown ids', async () => {
    await put(
      story('the-verge', 1, { imageState: 'todo', articleState: 'todo' }),
    );
    const t = storyDeps(response(fixture('small.jpg')));
    await prepareStory(db, 'the-verge_1', t.deps);
    await prepareStory(db, 'missing_1', t.deps);
    expect(t.fetcher).not.toHaveBeenCalled();
    expect((await get('the-verge_1')).imageState).toBe('todo');
  });
});

describe('prepareStory: articles', () => {
  const page = readFileSync(
    new URL('./fixtures/article.html', import.meta.url),
    'utf8',
  );

  it('stores the fetched article as full', async () => {
    await put(
      story('the-verge', 1, { imageState: 'none', articleState: 'pending' }),
    );
    const t = storyDeps(
      response(new TextEncoder().encode(page), 200, 'text/html; charset=utf-8'),
    );
    await prepareStory(db, 'the-verge_1', t.deps);
    const s = await get('the-verge_1');
    expect(s.articleState).toBe('full');
    expect(s.articleHtml).toContain('<blockquote>');
  });

  it('a blocked article becomes a preview', async () => {
    await put(
      story('the-verge', 1, { imageState: 'none', articleState: 'pending' }),
    );
    const t = storyDeps(response(new Uint8Array(0), 403, 'text/html'));
    await prepareStory(db, 'the-verge_1', t.deps);
    const s = await get('the-verge_1');
    expect(s.articleState).toBe('preview');
    expect(s.articleHtml).toBeNull();
  });

  it('an article too big for the row keeps the picture and shows the preview', async () => {
    await put(
      story('the-verge', 1, {
        imageState: 'pending',
        articleState: 'pending',
      }),
    );
    // D1 refuses any write that carries the article (a row over 2 MB).
    const tooBig = new Proxy(db, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (prop !== 'setDocFieldsOrIgnore' || typeof value !== 'function')
          return value;
        return (...args: unknown[]) => {
          const fields = args[2] as { articleHtml?: string | null };
          if (fields.articleHtml)
            return Promise.reject(
              new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG'),
            );
          return Reflect.apply(value, target, args) as unknown;
        };
      },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = storyDeps(response(jpegHeader(40, 30)));
    t.fetcher.mockImplementation((url: string) =>
      Promise.resolve(
        url === PIC
          ? response(jpegHeader(40, 30))
          : response(
              new TextEncoder().encode(page),
              200,
              'text/html; charset=utf-8',
            ),
      ),
    );
    await prepareStory(tooBig, 'the-verge_1', t.deps);
    const s = await get('the-verge_1');
    expect(s.articleState).toBe('preview');
    expect(s.articleHtml).toBeNull();
    expect(s.imageState).toBe('ready');
    expect(s.imageKey).not.toBeNull();
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain(
      'showing the preview',
    );
  });

  it('a transient D1 failure is thrown so the queue retries the job', async () => {
    await put(
      story('the-verge', 1, { imageState: 'none', articleState: 'pending' }),
    );
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'setDocFieldsOrIgnore')
          return () => Promise.reject(new Error('D1_ERROR: internal error'));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const t = storyDeps(
      response(new TextEncoder().encode(page), 200, 'text/html; charset=utf-8'),
    );
    await expect(prepareStory(flaky, 'the-verge_1', t.deps)).rejects.toThrow(
      'internal error',
    );
  });
});

// ─── prepareStories ──────────────────────────────────────────────────────────

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('prepareStories', () => {
  it('prepares stories side by side, at most PREPARE_JOB_CONCURRENCY at once', async () => {
    const ids: string[] = [];
    for (let n = 1; n <= 6; n++) {
      await put(story('the-verge', n, pictureOnly));
      ids.push(`the-verge_${n}`);
    }
    const t = storyDeps(response(fixture('small.jpg')), fakeImages());
    let inFlight = 0;
    let most = 0;
    t.deps.fetcher = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await tick(10);
      inFlight--;
      return response(fixture('small.jpg'));
    };
    await prepareStories(db, ids, t.deps);
    expect(PREPARE_JOB_CONCURRENCY).toBe(4);
    expect(most).toBe(PREPARE_JOB_CONCURRENCY);
    for (const id of ids) expect((await get(id)).imageState).toBe('ready');
  });

  it('finishes the other stories when one throws, then throws for a retry', async () => {
    await put(
      story('the-verge', 1, pictureOnly),
      story('the-verge', 2, pictureOnly),
    );
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'setDocFieldsOrIgnore')
          return (c: unknown, id: string, f: unknown) =>
            id === 'the-verge_1'
              ? Promise.reject(new Error('D1_ERROR: internal error'))
              : target.setDocFieldsOrIgnore(
                  c as typeof collections.readerStory,
                  id,
                  f as Partial<ReaderStory>,
                );
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const t = storyDeps(response(fixture('small.jpg')), fakeImages());
    await expect(
      prepareStories(flaky, ['the-verge_1', 'the-verge_2'], t.deps),
    ).rejects.toThrow('internal error');
    expect((await get('the-verge_2')).imageState).toBe('ready');
  });

  it('never runs two codec conversions at once', async () => {
    await put(
      story('the-verge', 1, pictureOnly),
      story('the-verge', 2, pictureOnly),
      story('the-verge', 3, pictureOnly),
    );
    const t = storyDeps(response(fixture('small.jpg')));
    let inFlight = 0;
    let most = 0;
    t.codec.codec.decode.mockImplementation(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await tick(10);
      inFlight--;
      return image(40, 30);
    });
    await prepareStories(
      db,
      ['the-verge_1', 'the-verge_2', 'the-verge_3'],
      t.deps,
    );
    expect(t.codec.codec.decode).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });
});

describe('the daily Images cap', () => {
  it('lets IMAGES_DAILY_CAP conversions through a UTC day, then says no and logs once', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const answers: boolean[] = [];
    for (let i = 0; i < IMAGES_DAILY_CAP + 5; i++)
      answers.push(await takeImagesConversion(db, NOW));
    expect(answers.filter(Boolean)).toHaveLength(IMAGES_DAILY_CAP);
    expect(answers.slice(IMAGES_DAILY_CAP).every((a) => !a)).toBe(true);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0]?.[0])).toContain(
      `daily cap of ${IMAGES_DAILY_CAP} Images conversions reached for 2026-12-14`,
    );
    // Kept in D1: the count shows the day's demand.
    const row = await db.getDoc(
      collections.readerImagesDay,
      'images_2026-12-14',
    );
    expect(row?.count).toBe(IMAGES_DAILY_CAP + 5);
    // A new UTC day starts again.
    expect(await takeImagesConversion(db, NOW + 24 * 3_600_000)).toBe(true);
  });

  it('IMAGES_DAILY_CAP keeps a 31-day month inside the 5,000 free transformations', () => {
    expect(IMAGES_DAILY_CAP * 31).toBeLessThanOrEqual(5_000);
  });

  it('over the cap the picture goes through the codec, never the binding', async () => {
    await put(story('the-verge', 1, pictureOnly));
    const images = fakeImages();
    const t = storyDeps(response(jpegHeader(40, 30)), images);
    t.deps.allowImages = () => Promise.resolve(false);
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(images.toWebp).not.toHaveBeenCalled();
    expect(t.codec.codec.encodeWebp).toHaveBeenCalled();
    expect((await get('the-verge_1')).imageState).toBe('ready');
  });

  it('a cap that cannot be read uses the codec', async () => {
    await put(story('the-verge', 1, pictureOnly));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const images = fakeImages();
    const t = storyDeps(response(jpegHeader(40, 30)), images);
    t.deps.allowImages = () => Promise.reject(new Error('D1 down'));
    await prepareStory(db, 'the-verge_1', t.deps);
    expect(images.toWebp).not.toHaveBeenCalled();
    expect((await get('the-verge_1')).imageState).toBe('ready');
  });
});
