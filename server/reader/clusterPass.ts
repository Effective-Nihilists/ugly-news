// The hourly clustering pass: file every story imported since the last pass
// into a group. Runs after the hour's feed checks (the last readerFeedBatch
// queues it). Embeds the new stories in one batched call, loads the last 48
// hours of vectors from D1 and compares them in memory (cluster.ts). No
// vector database: the window is small and a full scan is cheaper.
import type { SqliteExec } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { z } from 'zod';
import { collections } from '../../shared/collections';
import { catalog } from '../../shared/reader/catalog';
import { ReaderStorySchema } from '../../shared/reader/schemas';
import {
  assignClusters,
  decodeVec,
  embedInput,
  encodeVec,
  GROUP_SPAN_MS,
  quantize,
  siteGroups,
  VEC_DIMS,
  type ClusterState,
  type NewStory,
  type WindowStory,
} from './cluster';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { plainText } from './sanitize';

/** Stories one pass files; more waiting queues another pass. */
export const PASS_LIMIT = 300;
/** Texts per embedding call. */
const EMBED_BATCH = 100;
/** Vectors and groups are kept this long (the window is 48 h plus slack). */
export const VEC_TTL_MS = 72 * 3_600_000;
/** Window rows read per query. */
const WINDOW_PAGE = 2000;
/**
 * A story still ungrouped after this is listed anyway (stories.ts), so a pass
 * that keeps failing never hides stories for long.
 */
export const PENDING_MAX_MS = 2 * 3_600_000;

export type Embed = (texts: string[]) => Promise<number[][]>;

export interface ClusterPassDeps {
  db: ReaderDb;
  sql: SqliteExec;
  embed: Embed;
  now: number;
}

export interface ClusterPassResult {
  filed: number;
  embedded: number;
  joined: number;
  merges: number;
  /** More stories are waiting than one pass takes. */
  more: boolean;
}

const f = (alias: string, field: string): string =>
  `json_extract(${alias}.data,'$.${field}')`;

const DataRow = z.object({ _id: z.string(), data: z.string() });
const IdRow = z.object({ _id: z.string() });

async function rows<T>(
  sql: SqliteExec,
  schema: z.ZodType<T>,
  query: string,
  params: unknown[],
): Promise<T[]> {
  const raw = await withD1Retry(() => sql.all<unknown>(query, params));
  return raw.flatMap((r) => {
    const p = schema.safeParse(r);
    if (p.success) return [p.data];
    console.error(`[reader/cluster] bad row: ${p.error.message}`);
    return [];
  });
}

function parseJson(id: string, data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    console.error(`[reader/cluster] ${id}: data is not JSON`);
    return null;
  }
}

const VecData = z.object({
  siteId: z.string(),
  publishedAt: z.number(),
  clusterId: z.string(),
  vec: z.string(),
  template: z.boolean(),
});
const ClusterData = z.object({
  firstAt: z.number(),
  members: z.number(),
  anchor: z.string(),
});

/** Stories without a group, published in the window, oldest first. */
async function pendingStories(deps: ClusterPassDeps) {
  const found = await rows(
    deps.sql,
    DataRow,
    `SELECT s._id AS _id, s.data AS data FROM "readerStory" s
     WHERE ${f('s', 'publishedAt')} >= ? AND ${f('s', 'clusterId')} IS NULL
     ORDER BY ${f('s', 'publishedAt')} ASC, s._id ASC
     LIMIT ?`,
    [deps.now - GROUP_SPAN_MS, PASS_LIMIT + 1],
  );
  const out = found.flatMap((r) => {
    const p = ReaderStorySchema.safeParse(parseJson(r._id, r.data));
    if (p.success) return [{ id: r._id, ...p.data }];
    console.error(`[reader/cluster] story ${r._id}: ${p.error.message}`);
    return [];
  });
  return { stories: out.slice(0, PASS_LIMIT), more: found.length > PASS_LIMIT };
}

/** The last 48 hours (plus a little) of story vectors. */
async function loadWindow(deps: ClusterPassDeps): Promise<WindowStory[]> {
  const out: WindowStory[] = [];
  const since = deps.now - GROUP_SPAN_MS - 3_600_000;
  let after: { at: number; id: string } | null = null;
  for (;;) {
    const page: z.infer<typeof DataRow>[] = await rows(
      deps.sql,
      DataRow,
      `SELECT v._id AS _id, v.data AS data FROM "readerStoryVec" v
       WHERE ${f('v', 'publishedAt')} >= ?${
         after
           ? ` AND (${f('v', 'publishedAt')} > ? OR (${f('v', 'publishedAt')} = ? AND v._id > ?))`
           : ''
       }
       ORDER BY ${f('v', 'publishedAt')} ASC, v._id ASC
       LIMIT ?`,
      after
        ? [since, after.at, after.at, after.id, WINDOW_PAGE]
        : [since, WINDOW_PAGE],
    );
    for (const r of page) {
      const p = VecData.safeParse(parseJson(r._id, r.data));
      if (!p.success) continue;
      const vec = decodeVec(p.data.vec);
      if (!vec) continue;
      out.push({ id: r._id, ...p.data, vec });
    }
    const last = page.at(-1);
    if (page.length < WINDOW_PAGE || !last) return out;
    const lastAt = VecData.safeParse(parseJson(last._id, last.data));
    if (!lastAt.success) return out;
    after = { at: lastAt.data.publishedAt, id: last._id };
  }
}

async function loadClusters(deps: ClusterPassDeps): Promise<ClusterState[]> {
  const found = await rows(
    deps.sql,
    DataRow,
    `SELECT c._id AS _id, c.data AS data FROM "readerCluster" c
     WHERE ${f('c', 'firstAt')} >= ?`,
    [deps.now - VEC_TTL_MS],
  );
  return found.flatMap((r) => {
    const p = ClusterData.safeParse(parseJson(r._id, r.data));
    if (!p.success) return [];
    const anchor = decodeVec(p.data.anchor);
    return anchor ? [{ id: r._id, ...p.data, anchor }] : [];
  });
}

/** Names for cleaning titles: the catalog's, or the user-added site's. */
async function siteNames(
  db: ReaderDb,
  siteIds: string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const user: string[] = [];
  for (const id of new Set(siteIds)) {
    const site = catalog.siteById.get(id);
    if (site) names.set(id, site.name);
    else if (id.startsWith('u_')) user.push(id);
  }
  for (let i = 0; i < user.length; i += 100) {
    const part = user.slice(i, i + 100);
    const docs = await withD1Retry(() =>
      db.getByIds(collections.readerUserSite, part),
    );
    docs.forEach((d, j) => {
      if (d) names.set(part[j]!, d.name);
    });
  }
  return names;
}

async function setStoryCluster(
  db: ReaderDb,
  id: string,
  clusterId: string,
): Promise<void> {
  await withD1Retry(() =>
    db.setDocFieldsOrIgnore(collections.readerStory, id, { clusterId }),
  );
}

/** Delete vectors and groups past 72 hours. */
async function prune(deps: ClusterPassDeps): Promise<void> {
  const cut = deps.now - VEC_TTL_MS;
  await withD1Retry(() =>
    deps.sql.run(
      `DELETE FROM "readerStoryVec" WHERE ${f('readerStoryVec', 'publishedAt')} < ?`,
      [cut],
    ),
  );
  await withD1Retry(() =>
    deps.sql.run(
      `DELETE FROM "readerCluster" WHERE ${f('readerCluster', 'firstAt')} < ?`,
      [cut],
    ),
  );
}

export async function runClusterPass(
  deps: ClusterPassDeps,
): Promise<ClusterPassResult> {
  // The framework creates d1 tables lazily; raw SQL needs them to exist.
  await withD1Retry(() => deps.db.getDoc(collections.readerStory, ''));
  await withD1Retry(() => deps.db.getDoc(collections.readerStoryVec, ''));
  await withD1Retry(() => deps.db.getDoc(collections.readerCluster, ''));

  const { stories, more } = await pendingStories(deps);
  if (stories.length === 0) {
    await prune(deps);
    return { filed: 0, embedded: 0, joined: 0, merges: 0, more: false };
  }

  // Embed the groupable ones. A failure throws: the stories stay pending and
  // the next pass (or the 2-hour fallback in the list) takes them.
  const names = await siteNames(
    deps.db,
    stories.map((s) => s.siteId),
  );
  const inputs: { id: string; text: string }[] = [];
  for (const s of stories) {
    if (!siteGroups(s.siteId)) continue;
    const text = embedInput(
      s.title,
      names.get(s.siteId) ?? '',
      plainText(s.feedHtml),
    );
    if (text) inputs.push({ id: s.id, text });
  }
  const vecs = new Map<string, Int8Array>();
  for (let i = 0; i < inputs.length; i += EMBED_BATCH) {
    const part = inputs.slice(i, i + EMBED_BATCH);
    const out = await deps.embed(part.map((p) => p.text));
    if (out.length !== part.length)
      throw new Error(
        `[reader/cluster] embed returned ${out.length} vectors for ${part.length} texts`,
      );
    part.forEach((p, j) => {
      const v = out[j]!;
      if (v.length === VEC_DIMS) vecs.set(p.id, quantize(v));
      else
        console.error(
          `[reader/cluster] ${p.id}: vector of ${v.length} dims, expected ${VEC_DIMS}`,
        );
    });
  }

  const [window, clusters] = await Promise.all([
    loadWindow(deps),
    loadClusters(deps),
  ]);
  const fresh: NewStory[] = stories.map((s) => ({
    id: s.id,
    siteId: s.siteId,
    publishedAt: s.publishedAt,
    vec: vecs.get(s.id) ?? null,
  }));
  const result = assignClusters(window, clusters, fresh);

  // Merges first, so the new stories' own writes land on the merged id.
  for (const m of result.merges) {
    const members = await rows(
      deps.sql,
      IdRow,
      `SELECT s._id AS _id FROM "readerStory" s WHERE ${f('s', 'clusterId')} = ?`,
      [m.from],
    );
    for (const { _id } of members) {
      await setStoryCluster(deps.db, _id, m.to);
      await withD1Retry(() =>
        deps.db.setDocFieldsOrIgnore(collections.readerStoryVec, _id, {
          clusterId: m.to,
        }),
      );
    }
    await withD1Retry(() =>
      deps.db.deleteDoc(collections.readerCluster, m.from),
    );
  }
  for (const c of result.clusters) {
    await withD1Retry(() =>
      deps.db.setDoc(collections.readerCluster, {
        _id: c.id,
        firstAt: c.firstAt,
        members: c.members,
        anchor: encodeVec(c.anchor),
        ...dbDefaults(),
      }),
    );
  }
  const byId = new Map(stories.map((s) => [s.id, s]));
  let joined = 0;
  for (const a of result.assignments) {
    const s = byId.get(a.id)!;
    const vec = vecs.get(a.id);
    if (vec) {
      await withD1Retry(() =>
        deps.db.setDoc(collections.readerStoryVec, {
          _id: a.id,
          siteId: s.siteId,
          publishedAt: s.publishedAt,
          clusterId: a.clusterId,
          vec: encodeVec(vec),
          template: a.template,
          ...dbDefaults(),
        }),
      );
    }
    // The story's own write last: once it has a group it is listed.
    await setStoryCluster(deps.db, a.id, a.clusterId);
    if (a.clusterId !== a.id) joined += 1;
  }
  await prune(deps);
  return {
    filed: result.assignments.length,
    embedded: vecs.size,
    joined,
    merges: result.merges.length,
    more,
  };
}
