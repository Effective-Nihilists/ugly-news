// A fetch for URLs that come from feeds and users: it refuses anything that is
// not a public http(s) address, follows at most five redirects (checking every
// hop), caps the body size while it streams, and gives up after a timeout.
//
// Workers cannot resolve DNS, so the address check is on the literal host only:
// IP literals in non-public ranges and the reserved local names. A public name
// that resolves to a private address is not caught here; on Cloudflare such a
// fetch cannot reach a private network anyway.

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (compatible; UglyNews/1.0; +https://news.ugly.bot)';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class UnsafeUrlError extends Error {
  constructor(url: string) {
    super(`Refusing to fetch a non-public url: ${url}`);
    this.name = 'UnsafeUrlError';
  }
}

export class TooLargeError extends Error {
  constructor(url: string, maxBytes: number) {
    super(`Response from ${url} is larger than ${maxBytes} bytes`);
    this.name = 'TooLargeError';
  }
}

export class TooManyRedirectsError extends Error {
  constructor(url: string) {
    super(`More than ${MAX_REDIRECTS} redirects starting at ${url}`);
    this.name = 'TooManyRedirectsError';
  }
}

export interface SafeFetchOptions {
  timeoutMs: number;
  maxBytes: number;
  headers?: Record<string, string>;
}

export interface SafeFetchResult {
  status: number;
  url: string;
  headers: Headers;
  bytes: Uint8Array;
}

// ── address checks ─────────────────────────────────────────────────────────

function parseIPv4(host: string): number[] | null {
  // WHATWG URL already normalised hex, octal and integer forms to dotted quad.
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

function isPublicIPv4([a, b, c]: number[]): boolean {
  if (a === undefined || b === undefined || c === undefined) return false;
  if (a === 0) return false; // "this network", incl. 0.0.0.0
  if (a === 10) return false;
  if (a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64/10
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast 224/4, reserved 240/4, broadcast
  return true;
}

/** Eight 16-bit groups, or null. Expects the bracket-less form. */
/** Eight 16-bit groups, or null. Expects the bracket-less form. */
function parseIPv6(host: string): number[] | null {
  let text = host;
  // An embedded dotted IPv4 tail (URL normalises it to hex, but be safe):
  // rewrite it as the two hex groups it stands for.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4?.[1]) {
    const q = parseIPv4(v4[1]);
    if (!q) return null;
    const hi = ((q[0]! << 8) | q[1]!).toString(16);
    const lo = ((q[2]! << 8) | q[3]!).toString(16);
    text = `${text.slice(0, -v4[1].length)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const toGroups = (s: string): number[] | null => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = toGroups(halves[0] ?? '');
  const rest = halves.length === 2 ? toGroups(halves[1] ?? '') : [];
  if (!head || !rest) return null;
  const known = head.length + rest.length;
  if (halves.length === 2) {
    if (known > 7) return null;
    return [...head, ...new Array<number>(8 - known).fill(0), ...rest];
  }
  return known === 8 ? head : null;
}

function v4Of(hi: number, lo: number): number[] {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function isPublicIPv6(g: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const prefixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (prefixZero && g5 === 0) {
    // ::, ::1 and the deprecated IPv4-compatible ::a.b.c.d
    if (g6 === 0) return false;
    return isPublicIPv4(v4Of(g6, g7));
  }
  if (prefixZero && g5 === 0xffff) return isPublicIPv4(v4Of(g6, g7)); // mapped
  if (g0 === 0x64 && g1 === 0xff9b) return isPublicIPv4(v4Of(g6, g7)); // NAT64
  if (g0 === 0x2002) return isPublicIPv4(v4Of(g1, g2)); // 6to4
  if ((g0 & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return false; // site-local fec0::/10
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // documentation
  return true;
}

/** True when `url` is http(s) on a host that is not obviously local or private. */
export function isPublicHttpUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (host.startsWith('[')) {
    const groups = parseIPv6(host.slice(1, -1));
    return groups !== null && isPublicIPv6(groups);
  }
  const quad = parseIPv4(host);
  if (quad) return isPublicIPv4(quad);
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.local') || host.endsWith('.internal')) return false;
  // A bare all-numeric or dotted-numeric host that URL did not turn into an
  // IPv4 address is malformed; refuse it rather than let fetch guess.
  if (/^[\d.]+$/.test(host)) return false;
  return true;
}

/** http(s) on this machine's loopback: localhost, 127/8 or ::1. */
function isLoopbackHttpUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]') return true;
  return parseIPv4(host)?.[0] === 127;
}

// ── fetch ──────────────────────────────────────────────────────────────────

export interface SafeFetchPolicy {
  /** Test-only: also allow loopback hosts. See `fetcherFromEnv`. */
  allowLoopback?: boolean;
}

/** The same URL with a cache-key-busting query param (one per hour). */
function cacheBusted(url: string, now: number): string {
  const u = new URL(url);
  u.searchParams.set('_ugly', String(Math.floor(now / 3_600_000)));
  return u.toString();
}

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // The body is not needed; a failure to cancel it changes nothing.
  }
}

async function readCapped(
  res: Response,
  url: string,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Already failing; the cancel is best effort.
      }
      throw new TooLargeError(url, maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Fetch a public http(s) URL. Non-2xx statuses are returned, not thrown.
 * Throws UnsafeUrlError (start or any redirect hop is not public),
 * TooManyRedirectsError, TooLargeError, or the fetch/abort error.
 */
export async function safeFetch(
  url: string,
  opts: SafeFetchOptions,
  policy: SafeFetchPolicy = {},
): Promise<SafeFetchResult> {
  const allowed = (u: string): boolean =>
    isPublicHttpUrl(u) ||
    (policy.allowLoopback === true && isLoopbackHttpUrl(u));
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const headers = new Headers({
    'user-agent': DEFAULT_USER_AGENT,
    'accept': '*/*',
  });
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers.set(k, v);

  let current = url;
  let bustedLoop = false;
  for (let hop = 0; ; hop++) {
    if (!allowed(current)) throw new UnsafeUrlError(current);
    const res = await fetch(current, { headers, redirect: 'manual', signal });

    const location = res.headers.get('location');
    if (REDIRECT_STATUSES.has(res.status) && location) {
      await discard(res);
      if (hop >= MAX_REDIRECTS) throw new TooManyRedirectsError(url);
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new UnsafeUrlError(location);
      }
      if (next === current && !bustedLoop) {
        bustedLoop = true;
        next = cacheBusted(current, Date.now());
      }
      current = next;
      continue;
    }

    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await discard(res);
      throw new TooLargeError(current, opts.maxBytes);
    }
    const bytes = await readCapped(res, current, opts.maxBytes);
    return { status: res.status, url: current, headers: res.headers, bytes };
  }
}

/**
 * The fetcher for adding a site. Plain `safeFetch` unless the e2e run sets
 * READER_ALLOW_LOOPBACK=1 (playwright.config.ts) so "add a site" can reach a
 * fixture server on this machine. Only the Node dev server reads the flag;
 * it is ignored when NODE_ENV is production, and other private hosts stay
 * refused either way.
 */
export function fetcherFromEnv(
  env: Record<string, string | undefined>,
): typeof safeFetch {
  if (env.READER_ALLOW_LOOPBACK !== '1' || env.NODE_ENV === 'production')
    return safeFetch;
  return (url, opts) => safeFetch(url, opts, { allowLoopback: true });
}
