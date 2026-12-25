// A global daily cap on Cloudflare Images binding conversions. Pictures are
// prepared for every reader, signed in or not, so the count is kept in D1 (one
// row per UTC day, updated with the framework's versioned write), never in
// module memory, which each Worker isolate would have its own copy of. Past the
// cap, pictures go through the WASM codec instead.
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { utcDayKey } from './select';

/**
 * Binding conversions a UTC day. 150 x 31 days = 4,650, inside the 5,000 free
 * transformations a month.
 */
export const IMAGES_DAILY_CAP = 150;

/**
 * Count one conversion for today and say whether the binding may make it. The
 * call that goes one past the cap logs it, so the day it is hit shows once in
 * the worker log.
 */
export async function takeImagesConversion(
  db: ReaderDb,
  now: number,
  cap: number = IMAGES_DAILY_CAP,
): Promise<boolean> {
  const day = utcDayKey(now);
  const id = `images_${day}`;
  const inc = () =>
    withD1Retry(() =>
      db.setDocOpOrIgnore(collections.readerImagesDay, id, {
        $inc: { count: 1 },
      }),
    );
  let doc = await inc();
  if (!doc) {
    await withD1Retry(() =>
      db.setDoc(
        collections.readerImagesDay,
        { _id: id, day, count: 0, ...dbDefaults() },
        { skipIfExists: true },
      ),
    );
    doc = await inc();
  }
  if (!doc) return false;
  if (doc.count === cap + 1) {
    console.info(
      `[reader/images] daily cap of ${cap} Images conversions reached for ${day}; pictures use the WASM codec until 00:00 UTC`,
    );
  }
  return doc.count <= cap;
}
