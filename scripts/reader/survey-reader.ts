/**
 * Reader view survey: for every catalog site, take the newest story in its
 * feed and record what reader view would show for it:
 *   full article  the feed carries the full post (150+ words), or
 *                 fetchArticle cleaned the publisher's page
 *   preview only  neither: the reader says "This site only shares a preview."
 *   no stories    the feed failed or had no story with an address
 * 8 sites at a time. Writes docs/superpowers/specs/2026-12-14-reader-survey.md.
 *
 * Run: pnpm run reader:survey
 */
import { writeFileSync } from 'node:fs';
import { catalog } from '../../shared/reader/catalog';
import type { CatalogSite } from '../../shared/reader/catalog';
import { ARTICLE_MIN_WORDS, fetchArticle } from '../../server/reader/article';
import { describeError } from '../../server/reader/ingest';
import { decodeFeedBytes, parseFeed } from '../../server/reader/parseFeed';
import { safeFetch } from '../../server/reader/safeFetch';
import { sanitizeHtml, wordCount } from '../../server/reader/sanitize';

const CONCURRENCY = 8;
const OUT = 'docs/superpowers/specs/2026-12-14-reader-survey.md';

type Result = 'full article' | 'preview only' | 'no stories';

interface Row {
  site: CatalogSite;
  result: Result;
  detail: string;
}

async function survey(site: CatalogSite, now: number): Promise<Row> {
  let items;
  try {
    const res = await safeFetch(site.feedUrl, {
      timeoutMs: 20_000,
      maxBytes: 8 * 1024 * 1024,
    });
    if (res.status < 200 || res.status >= 300)
      return { site, result: 'no stories', detail: `feed HTTP ${res.status}` };
    items = parseFeed(
      decodeFeedBytes(res.bytes, res.headers.get('content-type')),
      res.url,
      now,
    );
  } catch (error) {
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
  const article = await fetchArticle(newest.url);
  return article
    ? {
        site,
        result: 'full article',
        detail: `from the page (${wordCount(article.html)} words)`,
      }
    : { site, result: 'preview only', detail: 'page blocked or too short' };
}

async function main(): Promise<void> {
  const now = Date.now();
  const sites = catalog.sites;
  const rows: Row[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const site = sites[next++];
      if (!site) return;
      const row = await survey(site, now);
      rows.push(row);
      if (rows.length % 50 === 0)
        console.error(`… ${rows.length}/${sites.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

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
    `- ${rows.length} sites`,
    `- Full article: ${count('full article')} (${fromFeed} from the feed itself, ${count('full article') - fromFeed} from the page)`,
    `- Preview only: ${count('preview only')}`,
    `- No stories: ${count('no stories')}`,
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
    `${rows.length} sites: ${count('full article')} full article, ${count('preview only')} preview only, ${count('no stories')} no stories. Wrote ${OUT}`,
  );
}

void main();
