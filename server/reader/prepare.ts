// Preparing stories just before they are shown. The client sends the ids of the
// next ~10 stories; the ones with work left are marked `pending` and share one
// readerPrepareStories job, which works on them side by side. It converts the lead picture to a WebP in R2 once
// for every reader (the Images binding first, up to a global daily cap, and our
// WASM codec as the fallback)
// and, for summary-only feeds, fetches and cleans the article.
import type { ImagesAdapter, StorageAdapter } from 'ugly-app/server';
import { getAdapter } from 'ugly-app/server/adapter/workers';
import type { DocFields } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import type {
  ReaderStory,
  StoryCard,
  StoryCardImageState,
} from '../../shared/reader/types';
import type { ReaderArticleState } from '../../shared/reader/schemas';
import { fetchArticle } from './article';
import { convertPicture, type ImageCodec } from './codec';
import { isTransientD1Error, withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { imageSize } from './imageSize';
import { takeImagesConversion } from './imagesCap';
import { describeError, type Fetcher } from './ingest';
import { pictureKey, READER_PICTURE_BUCKET } from './pictureBucket';
import { enqueueTask } from './queue';
import { safeFetch } from './safeFetch';
import { adapterDeps, cardImage, cardImageState } from './stories';

/** Ids per readerPrepare call. */
export const PREPARE_MAX_IDS = 12;
/** A `pending` story whose job started longer ago than this is queued again. */
export const PREPARE_RETRY_MS = 2 * 60_000;
/**
 * Stories one readerPrepareStories job works on at once. Pictures through the
 * Images binding run side by side; the fallback codec still runs one at a time
 * (withCodecLock), since a 9 MP conversion peaks near 100 MB of 128.
 */
export const PREPARE_JOB_CONCURRENCY = 4;
export const PICTURE_MAX_BYTES = 15 * 1024 * 1024;
export const PICTURE_TIMEOUT_MS = 10_000;
export const PICTURE_MAX_WIDTH = 1200;
export const PICTURE_QUALITY = 75;
/** Comics stay legible at full width. */
export const COMIC_QUALITY = 90;

// ─── Endpoint ────────────────────────────────────────────────────────────────

export interface PrepareDeps {
  db: ReaderDb;
  now: number;
  /** Public address of an R2 key (the same mapping the story list uses). */
  imageUrl: (key: string) => string;
  /** Queue one readerPrepareStories job for these stories. */
  enqueue: (storyIds: string[]) => Promise<void>;
  /**
   * Pictures done in the call: download, resize through the Images binding,
   * store. Absent, or no binding (Node dev), and pictures go to the job.
   */
  picture?: PictureNowDeps;
}

/** What a picture needs in the call: everything but the fallback codec. */
export type PictureNowDeps = Omit<PrepareStoryDeps, 'codec'>;

/** The request-time deps: the story list's picture mapping and the queue. */
export function prepareDeps(db: ReaderDb): PrepareDeps {
  const { imageUrl, now } = adapterDeps(db);
  return {
    db,
    now,
    imageUrl,
    enqueue: (storyIds) => enqueueTask('readerPrepareStories', { storyIds }),
    picture: {
      images: getAdapter().images,
      storage: getAdapter().storage,
      allowImages: () => takeImagesConversion(db, Date.now()),
      fetcher: safeFetch,
    },
  };
}

export interface PrepareState {
  id: string;
  imageState: StoryCardImageState;
  image: StoryCard['image'];
  articleState: ReaderArticleState;
}

function needsWork(
  state: ReaderStory['imageState'] | ReaderStory['articleState'],
  prepareAt: number | null,
  now: number,
): boolean {
  if (state === 'todo') return true;
  return state === 'pending' && (prepareAt ?? 0) <= now - PREPARE_RETRY_MS;
}

/**
 * Prepares the stories the reader is about to reach. The picture is done in
 * the call (download, resize through the Images binding, store), so the
 * answer carries it ready. The article, and a picture the binding cannot take
 * (over the daily cap, a binding error, Node dev), go to one
 * readerPrepareStories job. Unknown ids are left out. Article work is for
 * signed-in callers only; the picture is shared by everyone, so any caller
 * prepares it.
 */
export async function readerPrepare(
  deps: PrepareDeps,
  userId: string | null,
  storyIds: string[],
): Promise<{ states: PrepareState[] }> {
  const ids = [...new Set(storyIds)].slice(0, PREPARE_MAX_IDS);
  const docs = ids.length
    ? await withD1Retry(() => deps.db.getByIds(collections.readerStory, ids))
    : [];

  const stories: ReaderStory[] = [];
  const pictureNow: ReaderStory[] = [];
  const queued = new Set<string>();
  for (const [i, found] of docs.entries()) {
    const id = ids[i];
    if (!found || id === undefined) continue;
    let s: ReaderStory = found;
    const picture = needsWork(s.imageState, s.prepareAt, deps.now);
    const article =
      userId !== null && needsWork(s.articleState, s.prepareAt, deps.now);
    if (picture || article) {
      // Marking pending first keeps a second caller from doing the same work.
      const fields: DocFields<ReaderStory> = { prepareAt: deps.now };
      if (picture) fields.imageState = 'pending';
      if (article) fields.articleState = 'pending';
      const updated = await withD1Retry(() =>
        deps.db.setDocFieldsOrIgnore(collections.readerStory, id, fields),
      );
      if (updated) {
        s = updated;
        if (article) queued.add(id);
        if (picture) {
          if (deps.picture?.images) pictureNow.push(s);
          else queued.add(id);
        }
      }
    }
    stories.push(s);
  }

  const done = new Map<string, ReaderStory>();
  const pictureDeps = deps.picture;
  if (pictureDeps) {
    await inLanes(pictureNow, async (s) => {
      try {
        const fields = await preparePicture(s._id, s, pictureDeps, null);
        if (!fields) {
          queued.add(s._id);
          return;
        }
        const updated = await withD1Retry(() =>
          deps.db.setDocFieldsOrIgnore(collections.readerStory, s._id, fields),
        );
        if (updated) done.set(s._id, updated);
      } catch (e) {
        // Storing the result failed: the job does the picture again.
        console.warn(
          `[reader/prepare] ${s._id}: picture not stored in the call, queued: ${describeError(e)}`,
        );
        queued.add(s._id);
      }
    });
  }

  if (queued.size > 0) {
    const jobIds = [...queued];
    await deps.enqueue(jobIds).catch((e: unknown) => {
      // The stories stay pending; the next call after 2 minutes retries.
      console.error(
        `[reader/prepare] could not queue ${jobIds.join(', ')}: ${describeError(e)}`,
      );
    });
  }

  const states = stories.map((found) => {
    const s = done.get(found._id) ?? found;
    return {
      id: s._id,
      imageState: cardImageState(s.imageState),
      image: cardImage(s, deps.imageUrl),
      articleState: s.articleState,
    };
  });
  return { states };
}

/** Runs `work` over `items`, PREPARE_JOB_CONCURRENCY at a time. */
async function inLanes<T>(
  items: T[],
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(
    Array.from(
      { length: Math.min(PREPARE_JOB_CONCURRENCY, items.length) },
      lane,
    ),
  );
}

// ─── Job ─────────────────────────────────────────────────────────────────────

export interface PrepareStoryDeps {
  /** The Cloudflare Images binding; undefined on Node dev. */
  images?: ImagesAdapter | undefined;
  /**
   * Counts one binding conversion against the global daily cap and says
   * whether it may go ahead (takeImagesConversion). False: use the codec.
   */
  allowImages: () => Promise<boolean>;
  /** The fallback WASM codec, loaded only when needed. */
  codec: () => Promise<ImageCodec>;
  fetcher: Fetcher;
  storage: Pick<StorageAdapter, 'put'>;
}

type PictureFields = Pick<
  ReaderStory,
  'imageState' | 'imageKey' | 'imageW' | 'imageH'
>;

const FAILED: PictureFields = {
  imageState: 'failed',
  imageKey: null,
  imageW: null,
  imageH: null,
};

async function store(
  storyId: string,
  publishedAt: number,
  webp: { bytes: Uint8Array; width: number; height: number },
  deps: PictureNowDeps,
): Promise<PictureFields> {
  const key = pictureKey(storyId, publishedAt);
  await deps.storage.put(READER_PICTURE_BUCKET, key, webp.bytes, 'image/webp');
  return {
    imageState: 'ready',
    imageKey: key,
    imageW: webp.width,
    imageH: webp.height,
  };
}

/** The daily cap's answer; a failure to read it uses the codec. */
async function mayUseBinding(
  storyId: string,
  deps: PictureNowDeps,
): Promise<boolean> {
  try {
    return await deps.allowImages();
  } catch (e) {
    console.warn(
      `[reader/prepare] ${storyId}: could not read the Images cap, using the codec: ${describeError(e)}`,
    );
    return false;
  }
}

/**
 * The end of the codec queue in this isolate. Not per-user state: it only
 * keeps two fallback conversions from sharing one Worker's 128 MB, whether
 * they come from one job or from two queue invocations in the same isolate.
 */
let codecTail: Promise<unknown> = Promise.resolve();

function withCodecLock<T>(run: () => Promise<T>): Promise<T> {
  const result = codecTail.then(run, run);
  codecTail = result.catch(() => undefined);
  return result;
}

/**
 * Downloads and resizes one story's picture. `codec` null means the call is
 * a request: a picture the binding cannot take returns null, for the job.
 */
async function preparePicture(
  storyId: string,
  s: ReaderStory,
  deps: PictureNowDeps,
  codec: PrepareStoryDeps['codec'] | null,
): Promise<PictureFields | null> {
  if (!s.imageSrc)
    return { imageState: 'none', imageKey: null, imageW: null, imageH: null };
  if (!codec && !deps.images) return null;
  try {
    const res = await deps.fetcher(s.imageSrc, {
      timeoutMs: PICTURE_TIMEOUT_MS,
      maxBytes: PICTURE_MAX_BYTES,
      headers: { accept: 'image/avif,image/webp,image/*;q=0.8' },
    });
    if (res.status < 200 || res.status >= 300) {
      console.warn(
        `[reader/prepare] ${storyId}: picture answered ${res.status}`,
      );
      return FAILED;
    }
    const bytes = res.bytes;
    // Animated pictures keep the publisher's address and never go to the
    // binding (a WebP of one frame would lose the animation).
    const info = imageSize(bytes);
    if (info?.animated) {
      return {
        imageState: 'ready',
        imageKey: null,
        imageW: info.width,
        imageH: info.height,
      };
    }
    const comic = catalog.siteById.get(s.siteId)?.comic ?? false;
    const quality = comic ? COMIC_QUALITY : PICTURE_QUALITY;

    if (deps.images && (await mayUseBinding(storyId, deps))) {
      let webp: Awaited<ReturnType<ImagesAdapter['toWebp']>> | null = null;
      try {
        webp = await deps.images.toWebp(bytes, {
          maxWidth: PICTURE_MAX_WIDTH,
          quality,
        });
      } catch (e) {
        // Logged once per job; the fallback codec takes over (9 MP limit).
        console.warn(
          `[reader/prepare] ${storyId}: Images binding failed, using the codec: ${describeError(e)}`,
        );
      }
      // Outside the try: an R2 failure is not a binding failure, and must not
      // trigger a second conversion.
      if (webp) return await store(storyId, s.publishedAt, webp, deps);
    }

    if (!codec) return null;
    const result = await withCodecLock(async () =>
      convertPicture(await codec(), bytes, {
        maxWidth: PICTURE_MAX_WIDTH,
        quality,
      }),
    );
    if (result.kind === 'webp')
      return await store(storyId, s.publishedAt, result, deps);
    if (result.kind === 'original') {
      // A still GIF without the binding: shown from the publisher.
      return {
        imageState: 'ready',
        imageKey: null,
        imageW: result.width,
        imageH: result.height,
      };
    }
    console.warn(`[reader/prepare] ${storyId}: picture ${result.reason}`);
    return FAILED;
  } catch (e) {
    console.warn(
      `[reader/prepare] ${storyId}: picture failed: ${describeError(e)}`,
    );
    return FAILED;
  }
}

async function prepareArticle(
  s: ReaderStory,
  deps: PrepareStoryDeps,
): Promise<Pick<ReaderStory, 'articleState' | 'articleHtml'>> {
  const article = await fetchArticle(s.url, deps.fetcher);
  return article
    ? { articleState: 'full', articleHtml: article.html }
    : { articleState: 'preview', articleHtml: null };
}

/**
 * Does the work readerPrepare marked `pending` on one story: the picture, the
 * article, or both (in parallel). Never throws for a bad picture or page.
 */
export async function prepareStory(
  db: ReaderDb,
  storyId: string,
  deps: PrepareStoryDeps,
): Promise<void> {
  const s = await withD1Retry(() =>
    db.getDoc(collections.readerStory, storyId),
  );
  if (!s) return;
  const picture = s.imageState === 'pending';
  const article = s.articleState === 'pending';
  if (!picture && !article) return;

  const [pictureFields, articleFields] = await Promise.all([
    picture ? preparePicture(storyId, s, deps, deps.codec) : null,
    article ? prepareArticle(s, deps) : null,
  ]);
  const fields: DocFields<ReaderStory> = {
    ...(pictureFields ?? {}),
    ...(articleFields ?? {}),
  };
  try {
    await withD1Retry(() =>
      db.setDocFieldsOrIgnore(collections.readerStory, storyId, fields),
    );
  } catch (error) {
    // A transient error that outlasted the retries is thrown, so the queue
    // runs the job again. Anything else (a row over D1's size limit) will fail
    // the same way every time: keep the picture and show the preview, so the
    // story never stays pending or comes back to the queue.
    if (isTransientD1Error(error) || !articleFields?.articleHtml) throw error;
    console.warn(
      `[reader/prepare] ${storyId}: could not store the article, showing the preview: ${describeError(error)}`,
    );
    await withD1Retry(() =>
      db.setDocFieldsOrIgnore(collections.readerStory, storyId, {
        ...(pictureFields ?? {}),
        articleState: 'preview',
        articleHtml: null,
      }),
    );
  }
}

/**
 * The readerPrepareStories job: prepares its stories PREPARE_JOB_CONCURRENCY at
 * a time. Every story is attempted; if any threw (a transient D1 error), the
 * first error is thrown afterwards so the queue retries the job, and the
 * stories already done are skipped on the retry (they are no longer pending).
 */
export async function prepareStories(
  db: ReaderDb,
  storyIds: string[],
  deps: PrepareStoryDeps,
): Promise<void> {
  let next = 0;
  const errors: unknown[] = [];
  const lane = async (): Promise<void> => {
    while (next < storyIds.length) {
      const id = storyIds[next++]!;
      try {
        await prepareStory(db, id, deps);
      } catch (e) {
        errors.push(e);
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(PREPARE_JOB_CONCURRENCY, storyIds.length) },
      lane,
    ),
  );
  if (errors.length > 0) throw errors[0];
}
