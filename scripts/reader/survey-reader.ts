/**
 * Reader view survey: for every catalog site, take the newest story in its
 * feed and record what reader view would show for it:
 *   full article  the feed carries the full post (150+ words), or
 *                 fetchArticle cleaned the publisher's page
 *   preview only  the page answered but was blocked (an HTTP error) or too
 *                 short to clean: the reader says "This site only shares a preview."
 *   no stories    the feed answered an HTTP error, could not be parsed, or
 *                 has no story with an address
 *   fetch failed  the feed or the page timed out or hit a network error, or
 *                 the clean-up threw: this run says nothing about the site
 * One request per site, 8 sites at a time; a site can land differently on a
 * rerun. Writes docs/superpowers/specs/2026-12-14-reader-survey.md.
 *
 * Run: pnpm run reader:survey
 */
import { writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { catalog } from '../../shared/reader/catalog';
import type { CatalogSite } from '../../shared/reader/catalog';
import { ARTICLE_MIN_WORDS, fetchArticle } from '../../server/reader/article';
import { describeError } from '../../server/reader/ingest';
import { decodeFeedBytes, parseFeed } from '../../server/reader/parseFeed';
import { safeFetch } from '../../server/reader/safeFetch';
import { sanitizeHtml, wordCount } from '../../server/reader/sanitize';

const CONCURRENCY = 8;
const OUT = 'docs/superpowers/specs/2026-12-14-reader-survey.md';

const RESULTS = [
  'full article',
  'preview only',
  'no stories',
  'fetch failed',
] as const;
type Result = (typeof RESULTS)[number];

interface Row {
  site: CatalogSite;
  result: Result;
  detail: string;
}

async function survey(site: CatalogSite, now: number): Promise<Row> {
  let res;
  try {
    res = await safeFetch(site.feedUrl, {
      timeoutMs: 20_000,
      maxBytes: 8 * 1024 * 1024,
    });
  } catch (error) {
    return {
      site,
      result: 'fetch failed',
      detail: `feed: ${describeError(error)}`,
    };
  }
  if (res.status < 200 || res.status >= 300)
    return { site, result: 'no stories', detail: `feed HTTP ${res.status}` };
  let items;
  try {
    items = parseFeed(
      decodeFeedBytes(res.bytes, res.headers.get('content-type')),
      res.url,
      now,
    );
  } catch (error) {
    // The feed answered but is not one we can read.
    return { site, result: 'no stories', detail: describeError(error) };
  }
  const newest = items
    .filter((i) => i.url !== null)
    .sort((a, b) => (b.publishedAt ?? now) - (a.publishedAt ?? now))[0];
  if (!newest?.url)
    return { site, result: 'no stories', detail: 'feed has no stories' };
  const feedWords = wordCount(sanitizeHtml(newest.html, newest.url));
  if (feedWords >= ARTICLE_MIN_WORDS)
    return {
      site,
      result: 'full article',
      detail: `in the feed (${feedWords} words)`,
    };
  // fetchArticle turns fetch errors into null; this fetcher keeps them, so a
  // timeout is not counted as a preview.
  let fetchError: unknown = null;
  let status: number | null = null;
  const recording: typeof safeFetch = async (url, opts) => {
    try {
      const r = await safeFetch(url, opts);
      status = r.status;
      return r;
    } catch (error) {
      fetchError = error;
      throw error;
    }
  };
  let article;
  try {
    article = await fetchArticle(newest.url, recording);
  } catch (error) {
    return {
      site,
      result: 'fetch failed',
      detail: `page: ${describeError(error)}`,
    };
  }
  if (article)
    return {
      site,
      result: 'full article',
      detail: `from the page (${wordCount(article.html)} words)`,
    };
  if (fetchError !== null)
    return {
      site,
      result: 'fetch failed',
      detail: `page: ${describeError(fetchError)}`,
    };
  return {
    site,
    result: 'preview only',
    detail:
      status !== null && (status < 200 || status >= 300)
        ? `page HTTP ${status}`
        : 'page too short to clean, or not HTML',
  };
}

async function main(): Promise<void> {
  const now = Date.now();
  const loadBefore = loadavg()[0] ?? 0;
  const sites = catalog.sites;
  const rows: Row[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const site = sites[next++];
      if (!site) return;
      let row: Row;
      try {
        row = await survey(site, now);
      } catch (error) {
        // One bad site must not lose the whole run.
        row = { site, result: 'fetch failed', detail: describeError(error) };
      }
      rows.push(row);
      if (rows.length % 50 === 0)
        console.error(`… ${rows.length}/${sites.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const loadAfter = loadavg()[0] ?? 0;

  const order = new Map(sites.map((s, i) => [s.id, i]));
  rows.sort(
    (a, b) => (order.get(a.site.id) ?? 0) - (order.get(b.site.id) ?? 0),
  );
  const count = (r: Result) => rows.filter((x) => x.result === r).length;
  const fromFeed = rows.filter((r) =>
    r.detail.startsWith('in the feed'),
  ).length;
  const date = new Date(now).toLocaleDateString('en-CA'); // local YYYY-MM-DD
  const cell = (s: string) => s.replace(/\|/g, '\\|');
  const lines = [
    '# Reader view survey',
    '',
    `Run on ${date} from a Mac with \`pnpm run reader:survey\`: the newest story of each`,
    'of the catalog sites, opened as reader view would open it. Repeat it from production',
    'after any future deploy, since Cloudflare addresses may be blocked by more sites.',
    '',
    `This is a single sample: one request per site, one story each, from one machine at`,
    `one time (load average ${loadBefore.toFixed(0)} at the start, ${loadAfter.toFixed(0)} at the end). A site can move`,
    'between results on a rerun. "Preview only" counts only pages that answered and were',
    'blocked or too short; timeouts and network errors are "fetch failed" and say nothing',
    'about the site.',
    '',
    `- ${rows.length} sites`,
    `- Full article: ${count('full article')} (${fromFeed} from the feed itself, ${count('full article') - fromFeed} from the page)`,
    `- Preview only: ${count('preview only')}`,
    `- No stories: ${count('no stories')}`,
    `- Fetch failed: ${count('fetch failed')}`,
    '',
    '| Site | Result | Detail |',
    '|---|---|---|',
    ...rows.map(
      (r) => `| ${cell(r.site.name)} | ${r.result} | ${cell(r.detail)} |`,
    ),
    '',
  ];
  writeFileSync(OUT, lines.join('\n'));
  console.log(
    `${rows.length} sites: ${RESULTS.map((r) => `${count(r)} ${r}`).join(', ')}. Wrote ${OUT}`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
