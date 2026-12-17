/**
 * Health check for every feed in the catalog.
 *
 * Fetches each catalog feed with safeFetch + parseFeed, 8 at a time, and prints
 * one line per problem:
 *   dead   HTTP error, network failure, refused url, or the body is not a feed
 *   empty  a feed with no items
 *   stale  the newest dated item is older than 30 days
 * then a total. Exits 1 when any feed is dead.
 *
 * Run: pnpm run reader:check-feeds
 */
import { catalog } from '../../shared/reader/catalog';
import type { CatalogSite } from '../../shared/reader/catalog';
import { decodeFeedBytes, parseFeed } from '../../server/reader/parseFeed';
import { safeFetch } from '../../server/reader/safeFetch';

const CONCURRENCY = 8;
const STALE_MS = 30 * 86_400_000;
const FETCH_OPTS = {
  timeoutMs: 20_000,
  maxBytes: 8 * 1024 * 1024,
  headers: {
    accept:
      'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
  },
};

type Kind = 'dead' | 'empty' | 'stale';

interface Problem {
  kind: Kind;
  site: CatalogSite;
  detail: string;
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause =
      error.cause instanceof Error ? `: ${error.cause.message}` : '';
    return `${error.name}: ${error.message}${cause}`;
  }
  return String(error);
}

async function check(site: CatalogSite, now: number): Promise<Problem | null> {
  try {
    const res = await safeFetch(site.feedUrl, FETCH_OPTS);
    if (res.status < 200 || res.status >= 300) {
      return { kind: 'dead', site, detail: `HTTP ${res.status}` };
    }
    const text = decodeFeedBytes(res.bytes, res.headers.get('content-type'));
    const items = parseFeed(text, res.url, now);
    if (items.length === 0) return { kind: 'empty', site, detail: 'no items' };
    const dated = items
      .map((i) => i.publishedAt)
      .filter((t): t is number => t !== null);
    if (dated.length > 0) {
      const newest = Math.max(...dated);
      if (newest < now - STALE_MS) {
        const days = Math.floor((now - newest) / 86_400_000);
        return {
          kind: 'stale',
          site,
          detail: `newest item ${new Date(newest).toISOString().slice(0, 10)} (${days} days)`,
        };
      }
    }
    return null;
  } catch (error) {
    return { kind: 'dead', site, detail: describe(error) };
  }
}

async function main(): Promise<void> {
  const now = Date.now();
  const sites = catalog.sites.filter((s) => !s.email); // newsletters: no feed
  const problems: Problem[] = [];
  let next = 0;
  let done = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      const site = sites[i];
      if (!site) return;
      const p = await check(site, now);
      done++;
      if (p) {
        problems.push(p);
        console.log(
          `${p.kind.padEnd(5)}  ${p.site.id}  ${p.site.feedUrl}  ${p.detail}`,
        );
      }
      if (done % 100 === 0) console.error(`… ${done}/${sites.length}`);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const count = (k: Kind) => problems.filter((p) => p.kind === k).length;
  const dead = count('dead');
  console.log(
    `\n${sites.length} feeds: ${sites.length - problems.length} ok, ${dead} dead, ${count('empty')} empty, ${count('stale')} stale`,
  );
  process.exitCode = dead > 0 ? 1 : 0;
}

void main();
