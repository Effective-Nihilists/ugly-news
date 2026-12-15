import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetcherFromEnv,
  isPublicHttpUrl,
  safeFetch,
  TooLargeError,
  TooManyRedirectsError,
  UnsafeUrlError,
} from '../../../server/reader/safeFetch';

const OPTS = { timeoutMs: 5000, maxBytes: 1000 };

type FetchArgs = [string, RequestInit | undefined];

function stubFetch(responder: (url: string, init?: RequestInit) => Response) {
  const calls: FetchArgs[] = [];
  const fn = vi.fn((input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push([url, init]);
    return Promise.resolve(responder(url, init));
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isPublicHttpUrl', () => {
  it('accepts public http and https urls', () => {
    for (const url of [
      'https://boingboing.net/feed',
      'http://rss.sciam.com/ScientificAmerican-Global',
      'https://8.8.8.8/',
      'https://[2606:4700:4700::1111]/',
      'https://172.32.0.1/',
      'https://100.128.0.1/',
      'https://local.example.com/',
      'https://localhostess.com/',
    ]) {
      expect(isPublicHttpUrl(url), url).toBe(true);
    }
  });

  it('rejects localhost, private, link-local and non-http addresses', () => {
    for (const url of [
      'http://localhost/',
      'http://LOCALHOST:8080/',
      'http://localhost./',
      'http://api.localhost/',
      'http://printer.local/',
      'http://metadata.google.internal/',
      'http://127.0.0.1/',
      'http://127.1.2.3/',
      'http://2130706433/', // 127.0.0.1 as one integer
      'http://0x7f.1/',
      'http://0.0.0.0/',
      'http://10.0.0.1/',
      'http://172.16.5.4/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://100.127.255.255/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::1]/',
      'http://[::]/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[ff02::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[::ffff:a9fe:a9fe]/',
      'http://[64:ff9b::7f00:1]/',
      'ftp://example.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/plain,hi',
      'https://user:pass@example.com/',
      'not a url',
      '',
    ]) {
      expect(isPublicHttpUrl(url), url).toBe(false);
    }
  });
});

describe('safeFetch', () => {
  it('returns status, final url, headers and bytes', async () => {
    const calls = stubFetch(
      () =>
        new Response('<rss/>', {
          status: 200,
          headers: { 'content-type': 'application/rss+xml' },
        }),
    );
    const res = await safeFetch('https://a.example/feed', {
      ...OPTS,
      headers: { accept: 'application/rss+xml' },
    });
    expect(res.status).toBe(200);
    expect(res.url).toBe('https://a.example/feed');
    expect(res.headers.get('content-type')).toBe('application/rss+xml');
    expect(new TextDecoder().decode(res.bytes)).toBe('<rss/>');
    const init = calls[0]![1]!;
    expect(init.redirect).toBe('manual');
    const headers = new Headers(init.headers);
    expect(headers.get('user-agent')).toBe(
      'Mozilla/5.0 (compatible; UglyNews/1.0; +https://news.ugly.bot)',
    );
    expect(headers.get('accept')).toBe('application/rss+xml');
  });

  it('returns error statuses instead of throwing', async () => {
    stubFetch(() => new Response('gone', { status: 404 }));
    const res = await safeFetch('https://a.example/feed', OPTS);
    expect(res.status).toBe(404);
  });

  it('rejects localhost, private, link-local and non-http addresses', async () => {
    const calls = stubFetch(() => new Response('x'));
    for (const url of [
      'http://localhost/',
      'http://10.1.2.3/',
      'http://169.254.169.254/',
      'file:///etc/passwd',
    ]) {
      await expect(safeFetch(url, OPTS), url).rejects.toThrow(UnsafeUrlError);
    }
    expect(calls).toHaveLength(0);
  });

  it('follows redirects, resolving relative locations', async () => {
    const calls = stubFetch((url) => {
      if (url === 'http://a.example/feed')
        return redirect('https://a.example/feed', 301);
      if (url === 'https://a.example/feed') return redirect('/rss.xml', 308);
      return new Response('ok');
    });
    const res = await safeFetch('http://a.example/feed', OPTS);
    expect(res.url).toBe('https://a.example/rss.xml');
    expect(calls.map((c) => c[0])).toEqual([
      'http://a.example/feed',
      'https://a.example/feed',
      'https://a.example/rss.xml',
    ]);
  });

  it('rechecks each redirect and rejects one to a private address', async () => {
    const calls = stubFetch(() => redirect('http://127.0.0.1:8080/admin'));
    await expect(safeFetch('https://a.example/feed', OPTS)).rejects.toThrow(
      UnsafeUrlError,
    );
    expect(calls).toHaveLength(1);

    const calls2 = stubFetch(() => redirect('http://[::ffff:192.168.0.1]/'));
    await expect(safeFetch('https://a.example/feed', OPTS)).rejects.toThrow(
      UnsafeUrlError,
    );
    expect(calls2).toHaveLength(1);
  });

  it('stops after 5 redirects', async () => {
    let n = 0;
    const calls = stubFetch(() => redirect(`https://a.example/${++n}`));
    await expect(safeFetch('https://a.example/0', OPTS)).rejects.toThrow(
      TooManyRedirectsError,
    );
    expect(calls).toHaveLength(6);

    // Exactly five redirects is fine.
    let m = 0;
    stubFetch(() =>
      m < 5 ? redirect(`https://a.example/${++m}`) : new Response('ok'),
    );
    const res = await safeFetch('https://a.example/0', OPTS);
    expect(res.url).toBe('https://a.example/5');
  });

  it('cache-busts a redirect that points back at the same url', async () => {
    // Cloudflare's cache key ignores the scheme, so a cached http→https
    // redirect can be served to the https url itself.
    const calls = stubFetch((url) =>
      url.includes('_ugly=') ? new Response('ok') : redirect(url, 301),
    );
    const res = await safeFetch('https://a.example/feed', OPTS);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]![0]).toMatch(/^https:\/\/a\.example\/feed\?_ugly=\d+$/);
  });

  it('throws TooLargeError past maxBytes', async () => {
    // A declared Content-Length over the cap fails before reading.
    stubFetch(
      () => new Response('small', { headers: { 'content-length': '5000' } }),
    );
    await expect(safeFetch('https://a.example/big', OPTS)).rejects.toThrow(
      TooLargeError,
    );

    // No Content-Length: the streamed byte counter catches it.
    let cancelled = false;
    let pulls = 0;
    stubFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls++;
              controller.enqueue(new Uint8Array(400));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    await expect(safeFetch('https://a.example/stream', OPTS)).rejects.toThrow(
      TooLargeError,
    );
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });

  it('accepts a body of exactly maxBytes', async () => {
    stubFetch(() => new Response(new Uint8Array(1000)));
    const res = await safeFetch('https://a.example/exact', OPTS);
    expect(res.bytes.byteLength).toBe(1000);
  });

  it('aborts after timeoutMs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason ?? new Error('aborted'));
            });
          }),
      ),
    );
    await expect(
      safeFetch('https://a.example/slow', { timeoutMs: 20, maxBytes: 10 }),
    ).rejects.toThrow();
  });
});

describe('fetcherFromEnv (the e2e loopback allowance)', () => {
  it('still rejects localhost and loopback when the flag is absent', async () => {
    const calls = stubFetch(() => new Response('x'));
    const fetcher = fetcherFromEnv({});
    expect(fetcher).toBe(safeFetch);
    for (const url of [
      'http://localhost:4391/',
      'http://127.0.0.1:4391/blog',
      'http://[::1]/',
    ]) {
      await expect(fetcher(url, OPTS), url).rejects.toThrow(UnsafeUrlError);
    }
    expect(calls).toHaveLength(0);
  });

  it('ignores any value but 1, and ignores the flag in production', async () => {
    stubFetch(() => new Response('x'));
    for (const env of [
      { READER_ALLOW_LOOPBACK: 'true' },
      { READER_ALLOW_LOOPBACK: '1', NODE_ENV: 'production' },
    ]) {
      await expect(
        fetcherFromEnv(env)('http://127.0.0.1/', OPTS),
      ).rejects.toThrow(UnsafeUrlError);
    }
  });

  it('with the flag allows loopback only, never other private hosts', async () => {
    const calls = stubFetch((url) =>
      url.endsWith('/hop') ? redirect('http://10.0.0.1/') : new Response('ok'),
    );
    const fetcher = fetcherFromEnv({ READER_ALLOW_LOOPBACK: '1' });
    const res = await fetcher('http://127.0.0.1:4391/feed', OPTS);
    expect(new TextDecoder().decode(res.bytes)).toBe('ok');
    await expect(fetcher('http://localhost/x', OPTS)).resolves.toBeTruthy();
    await expect(fetcher('http://10.1.2.3/', OPTS)).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(fetcher('http://127.0.0.1/hop', OPTS)).rejects.toThrow(
      UnsafeUrlError,
    );
    expect(calls.map((c) => c[0])).not.toContain('http://10.0.0.1/');
  });
});
