/**
 * Pictures we prepared, by the month their story was first seen: the stories
 * whose imageKey is under the reader's picture prefix. Each one is one Images
 * transformation (or one fallback conversion), so this is the number to set
 * beside the Images line on the Cloudflare bill each month (see the spec,
 * "Watch the cost").
 *
 * Reads a SQLite file with the framework's table layout, as ingest-local does:
 * `UGLY_SQLITE_PATH`, default `local/reader.db`. For production, point it at a
 * D1 export (`wrangler d1 export <db> --remote --output reader.sql`, then
 * `sqlite3 reader.db < reader.sql`).
 *
 * Run: pnpm exec tsx scripts/reader/picture-count.ts
 *
 * The daily clean-up deletes stories after 30 days, so only the current and
 * the previous month are complete: run it near the end of each month.
 *
 * Then the Images binding's own count per UTC day (readerImagesDay), which is
 * kept for good: days past the daily cap (IMAGES_DAILY_CAP) are marked, and
 * the error log has one "daily cap ... reached" line for each.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { IMAGES_DAILY_CAP } from '../../server/reader/imagesCap';
import { READER_PICTURE_PREFIX } from '../../server/reader/pictureBucket';

interface SyncDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

// eslint-disable-next-line @typescript-eslint/dot-notation
const path = process.env['UGLY_SQLITE_PATH'] ?? 'local/reader.db';
if (!existsSync(path)) throw new Error(`no SQLite file at ${path}`);
const file = new DatabaseSync(path);

const key = "json_extract(data,'$.imageKey')";
const RowSchema = z.object({ month: z.string(), pictures: z.number() });
const rows = file
  .prepare(
    `SELECT strftime('%Y-%m', json_extract(data,'$.firstSeenAt') / 1000, 'unixepoch') AS month,
            COUNT(*) AS pictures
     FROM "readerStory"
     WHERE ${key} IS NOT NULL AND substr(${key}, 1, ?) = ?
     GROUP BY month
     ORDER BY month`,
  )
  .all(READER_PICTURE_PREFIX.length, READER_PICTURE_PREFIX);

let total = 0;
for (const r of rows) {
  const p = RowSchema.safeParse(r);
  if (!p.success) {
    console.error('bad row', p.error.message);
    continue;
  }
  total += p.data.pictures;
  console.log(`${p.data.month}  ${String(p.data.pictures).padStart(7)}`);
}
console.log(`total    ${String(total).padStart(7)}`);

const DaySchema = z.object({ day: z.string(), count: z.number() });
let days: unknown[] = [];
try {
  days = file
    .prepare(
      `SELECT json_extract(data,'$.day') AS day, json_extract(data,'$.count') AS count
       FROM "readerImagesDay" ORDER BY day`,
    )
    .all();
} catch {
  // No binding conversion yet: the table is created on first use.
}
if (days.length > 0)
  console.log('\nImages binding, by UTC day (asked / allowed)');
for (const r of days) {
  const p = DaySchema.safeParse(r);
  if (!p.success) {
    console.error('bad row', p.error.message);
    continue;
  }
  const allowed = Math.min(p.data.count, IMAGES_DAILY_CAP);
  const capped = p.data.count > IMAGES_DAILY_CAP ? '  cap reached' : '';
  console.log(
    `${p.data.day}  ${String(p.data.count).padStart(7)} ${String(allowed).padStart(7)}${capped}`,
  );
}
