/**
 * Group the stories in a local SQLite file (from ingest-local.ts) the way the
 * hourly pass does, and print the groups with 2+ members, for tuning by eye.
 * Embeddings are cached in `<db>.vecs.json`, so reruns with new thresholds
 * cost nothing. Uses the owner's ugly.bot login for the embedding calls.
 *
 * Run: UGLY_SQLITE_PATH=local/grouping.db pnpm exec tsx scripts/reader/cluster-local.ts [--pairs]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createEmbeddingClient } from 'ugly-app/server';
import { z } from 'zod';
import { catalog } from '../../shared/reader/catalog';
import { ReaderStorySchema } from '../../shared/reader/schemas';
import {
  assignClusters,
  cosine,
  embedInput,
  norm,
  quantize,
  siteGroups,
  VEC_DIMS,
  type NewStory,
} from '../../server/reader/cluster';
import { plainText } from '../../server/reader/sanitize';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { all(...params: unknown[]): unknown[] };
  };
};

// eslint-disable-next-line @typescript-eslint/dot-notation
const path = process.env['UGLY_SQLITE_PATH'] ?? 'local/reader.db';
const file = new DatabaseSync(path);
const Row = z.object({ _id: z.string(), data: z.string() });
const stories = file
  .prepare('SELECT _id, data FROM "readerStory"')
  .all()
  .flatMap((r) => {
    const row = Row.parse(r);
    const s = ReaderStorySchema.safeParse(JSON.parse(row.data));
    return s.success ? [{ id: row._id, ...s.data }] : [];
  })
  .filter((s) => s.publishedAt >= Date.now() - 48 * 3_600_000);

const name = (siteId: string) => catalog.siteById.get(siteId)?.name ?? siteId;
const inputs = new Map<string, string>();
for (const s of stories) {
  if (!siteGroups(s.siteId)) continue;
  const text = embedInput(s.title, name(s.siteId), plainText(s.feedHtml));
  if (text) inputs.set(s.id, text);
}

const cachePath = `${path}.vecs.json`;
const Cache = z.record(z.string(), z.array(z.number()));
const cache: Record<string, number[]> = existsSync(cachePath)
  ? Cache.parse(JSON.parse(readFileSync(cachePath, 'utf8')))
  : {};
const missing = [...inputs.keys()].filter((id) => !cache[id]);
const client = createEmbeddingClient();
for (let i = 0; i < missing.length; i += 100) {
  const ids = missing.slice(i, i + 100);
  const vecs = await client.embedBatch(
    ids.map((id) => inputs.get(id)!),
    { dimensions: VEC_DIMS },
  );
  ids.forEach((id, j) => (cache[id] = vecs[j]!));
  console.error(
    `embedded ${Math.min(i + 100, missing.length)}/${missing.length}`,
  );
}
writeFileSync(cachePath, JSON.stringify(cache));

const fresh: NewStory[] = stories.map((s) => ({
  id: s.id,
  siteId: s.siteId,
  publishedAt: s.publishedAt,
  vec: cache[s.id] && inputs.has(s.id) ? quantize(cache[s.id]!) : null,
}));
const byId = new Map(stories.map((s) => [s.id, s]));

if (process.argv.includes('--pairs')) {
  // Every cross-site pair above 0.5, by band, for a look at the boundary.
  const vs = fresh.filter((f) => f.vec);
  const pairs: [number, string, string][] = [];
  for (let i = 0; i < vs.length; i++)
    for (let j = i + 1; j < vs.length; j++) {
      const a = vs[i]!;
      const b = vs[j]!;
      if (a.siteId === b.siteId) continue;
      const sim = cosine(a.vec!, norm(a.vec!), b.vec!, norm(b.vec!));
      if (sim >= 0.5) pairs.push([sim, a.id, b.id]);
    }
  pairs.sort((x, y) => y[0] - x[0]);
  for (const [sim, a, b] of pairs)
    console.log(
      `${sim.toFixed(3)}  ${byId.get(a)!.title.slice(0, 70)}  ||  ${byId.get(b)!.title.slice(0, 70)}`,
    );
  process.exit(0);
}

const { assignments } = assignClusters([], [], fresh);
const groups = new Map<string, string[]>();
for (const a of assignments)
  groups.set(a.clusterId, [...(groups.get(a.clusterId) ?? []), a.id]);
const multi = [...groups.values()]
  .filter((g) => g.length > 1)
  .sort((a, b) => b.length - a.length);
for (const g of multi) {
  console.log(`\n${g.length} stories`);
  for (const id of g) {
    const s = byId.get(id)!;
    console.log(
      `  ${name(s.siteId).padEnd(24).slice(0, 24)} ${s.title.slice(0, 100)}`,
    );
  }
}
console.log(
  `\n${stories.length} stories, ${fresh.filter((f) => f.vec).length} embedded, ${multi.length} groups of 2+ holding ${multi.reduce((n, g) => n + g.length, 0)} stories`,
);
process.exit(0);
