/**
 * How the ranked feed is doing, per reader and UTC day, from the readerEngageDay
 * counters: stories shown and opened in the first, second and later batches,
 * and the open rate of each. With ranking working, the first batch's open rate
 * is clearly higher than the later ones' (the design's success bar: at least
 * twice that of batches 3 and later).
 *
 * Reads a SQLite file with the framework's table layout, as picture-count does:
 * `UGLY_SQLITE_PATH`, default `local/reader.db`. For production, point it at a
 * D1 export (`wrangler d1 export <db> --remote --output reader.sql`, then
 * `sqlite3 reader.db < reader.sql`).
 *
 * Run: pnpm exec tsx scripts/reader/rank-stats.ts [userId]
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';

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
const only = process.argv[2];

const RowSchema = z.object({
  userId: z.string(),
  day: z.string(),
  counts: z.string(),
});
const CountsSchema = z.record(z.string(), z.number());

let rows: unknown[] = [];
try {
  rows = file
    .prepare(
      `SELECT json_extract(data,'$.userId') AS userId,
              json_extract(data,'$.day') AS day,
              json_extract(data,'$.counts') AS counts
       FROM "readerEngageDay" ORDER BY userId, day`,
    )
    .all();
} catch {
  console.log('No ranking counters yet (the table is created on first use).');
}

const pct = (a: number, b: number) =>
  b > 0 ? `${((100 * a) / b).toFixed(0)}%`.padStart(5) : '    -';
console.log(
  'user                  day          shown1 open1  rate1  shown2 open2  rate2  shown3+ open3+ rate3+  reads saves less',
);
for (const r of rows) {
  const p = RowSchema.safeParse(r);
  if (!p.success) {
    console.error('bad row', p.error.message);
    continue;
  }
  if (only && p.data.userId !== only) continue;
  const c = CountsSchema.safeParse(JSON.parse(p.data.counts));
  if (!c.success) continue;
  const n = (k: string) => c.data[k] ?? 0;
  const sum = (kind: string) =>
    n(`${kind}_b0`) + n(`${kind}_b1`) + n(`${kind}_b2`) + n(`${kind}_b3`);
  const cols = [1, 2, 3].map(
    (b) =>
      `${String(n(`shown_b${b}`)).padStart(6)} ${String(n(`open_b${b}`)).padStart(5)} ${pct(n(`open_b${b}`), n(`shown_b${b}`))}`,
  );
  console.log(
    `${p.data.userId.slice(0, 20).padEnd(21)} ${p.data.day}  ${cols.join('  ')}  ${String(sum('read')).padStart(5)} ${String(sum('save')).padStart(5)} ${String(sum('less')).padStart(4)}`,
  );
}
