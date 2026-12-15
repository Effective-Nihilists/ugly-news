# Simple Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the retired AI news app in `ugly-news` with a plain feed reader: grouped
sites, swiped or paged stories, reader view, read marks that sync, and pictures converted
to WebP only for stories about to be shown.

**Architecture:** An hourly Worker job checks every built-in feed (and followed user-added
feeds) in queued batches, saves at most 25 new stories per feed per day to D1, and stores
only the publisher's picture address. When the app builds its list, it asks the server to
prepare the next ~10 stories; a queue job fetches the picture, converts it to WebP with a
Cloudflare Images binding (our WASM codec as the dev and quota fallback), stores it in R2, and, for snippet-only feeds, fetches and cleans
the article. Read marks are append-only batches merged last-writer-wins, compacted daily.

**Tech Stack:** ugly-app (Cloudflare Workers, D1, R2, Queues, cron), React 18, zod,
fast-xml-parser, cheerio, `@jsquash/*` WASM codecs, Vitest, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-14-simple-reader-design.md](../specs/2026-12-14-simple-reader-design.md).
Mockup source: [docs/superpowers/specs/2026-12-14-reader-mockup/](../specs/2026-12-14-reader-mockup/)
(live: https://claude.ai/artifact/2qTmPQPVA1ASVhW5KS1bhj). Read both before starting.

## Global Constraints

- **Do not deploy.** The app is retired: keep the `retired` key in `.uglyapp` and the
  `exit 1` deploy scripts. No `ugly-app deploy`, `deploy:assets`, `publish` or `prod`.
- No AI anywhere in importing or reading: no `textGen`, `imageGen`, embeddings, Vectorize,
  clustering, summaries, ad gate, language filter.
- At most **25** stories saved per feed per UTC day (the newest ones). Stories, read marks
  and pictures are kept **30 days**; saved stories and their pictures never expire.
- Pictures: max **1,200 px** wide, never upscaled, WebP quality **75** (comic sites **90**),
  animated GIFs left as the publisher's file. Fallback is always the publisher's address
  or the text-only layout, never a broken image.
- All publisher HTML passes `sanitizeHtml` before storage. Every fetch of a feed, page,
  picture or user-supplied address goes through `safeFetch` (public http(s) only, each
  redirect rechecked, size and time limits).
- Reuse the existing cron strings only: hourly `'7 * * * *'` and daily `'0 10 * * *'`.
- Every D1 call in jobs goes through `withD1Retry`; bulk deletes go in bounded batches.
- Colors (Cobalt and butter): bg `#1d3bea`, ink `#fff`, soft `#d5dcff`, chip `#3a56f5`,
  on `#ffe873`, onInk `#101b5c`, page `#fff`, text `#0f1533`, muted `#59607d`,
  line `#dfe2ee`, tint `#eef0ff`. Dark mode (Night plum): bg `#2a1538`, ink `#f7effc`,
  on `#ff9fb8`, onInk `#3a0a1c`, page `#180c21`, text `#f4ecf8`, muted `#b7a5c2`.
  Fonts: Schibsted Grotesk (interface), Literata (reading text).
- Copy is sentence case with no em dashes. Exact strings fixed by the spec:
  "This site only shares a preview.", "See original".
- Workspace rules: pnpm only; never `git stash`; stage explicit paths; pull before every
  commit; commit and push to `main`; never patch `ugly-app` in `node_modules` (change it at
  the source, publish, bump). Run prettier only on files you touched. Commit messages end
  with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Follow `CLAUDE.md`: the home route `''` is `client/pages/HomePage.tsx` (replace its body,
  do not add a route); popups only via `useRouter().openPopup(..., { mode: 'transient' })`;
  framework components (`Pager`, `Pressable`, `Button`, `FlatList`, ...) with `data-id` and
  `aria-label`, never custom carousels or modals; full-bleed pages apply the safe-area insets;
  outside JSON (feed JSON-LD, fetch bodies) is parsed with zod `safeParse`, never `as`;
  no `any`; endpoints that fetch or store declare `rateLimit`.
- Work in a worktree: `git worktree add --detach ../.worktrees/ugly-news/reader origin/main`
  (and `../.worktrees/ugly-app/wasm` for Task 1), copying `.uglyapp` in with `cp -c`.
  Push with `git fetch origin && git rebase origin/main && git push origin HEAD:main`.
- Bump `ugly-app` with `pnpm add ugly-app@<exact>`, never `pnpm run upgrade` (it rewrites
  `tsconfig.json` and the `package.json` scripts, including the retired deploy guards).

## Review Focus

1. **A feed answers with an HTML error page, an empty body or broken XML.** That site is
   recorded as failing and the other feeds in the batch still import (Task 6 test
   `a broken feed does not stop the batch`).
2. **A publisher republishes an item with a new guid or a new date.** It must not show up
   twice or come back as unread: dedupe by URL as well as guid (Task 6 test
   `a republished item with a new guid is not saved again`).
3. **Dates in the future or absurdly old.** Future dates clamp to first-seen time so a
   story cannot sit on top for days; items older than 30 days are skipped (Task 5 test
   `clamps future dates`).
4. **A huge or hostile picture** (a 60-megapixel JPEG, a PNG bomb, an SVG, HTML served as
   image/jpeg). Size is read from the header before decoding; anything over the pixel
   limit or not JPEG/PNG/WebP/GIF falls back to the publisher's address without crashing
   the job (Task 10 test `rejects pictures over the pixel limit before decoding`).
5. **A story is pruned while it is still in someone's open list**, or `readerPrepare` gets
   an unknown id. The server skips it and the client drops it quietly (Task 10 test
   `unknown story ids are skipped`).

---

## File structure

```
shared/reader/
  catalog.json        moved from docs/superpowers/specs/2026-12-14-reader-catalog.json
  catalog.ts          typed catalog with stable ids, groups, comic flag
  types.ts            StoryCard, StoryFull, StoryLayout, MarkOp, PrefsOp, ...
  schemas.ts          zod schemas for the new collections
  requests.ts         reader endpoint definitions (req/authReq)
  subscriptions.ts    activeSiteIds and applyPrefsOp (pure)
  marks.ts            mergeMarks (pure)
  layout.ts           storyLayout, packSpreads (pure)
server/reader/
  safeFetch.ts        guarded fetch
  parseFeed.ts        RSS 2.0, Atom, RSS 1.0 to ParsedItem[]
  sanitize.ts         allowlist sanitizer, plainText
  select.ts           selectNewItems, nextCheckDelayMs (pure)
  ingest.ts           ingestFeed, readerHourly, readerFeedBatch
  discover.ts         find a feed from a pasted address
  prefs.ts            prefs and add-site handlers
  marks.ts            mark, saved handlers, compaction
  stories.ts          readerStories, readerStory handlers (raw SQL listing)
  prepare.ts          readerPrepare handler and prepareStory job
  imageSize.ts        read width/height/type from header bytes
  codec.ts            ImageCodec interface, convertPicture
  codec-wasm.ts       real codec on @jsquash (only file importing .wasm)
  article.ts          fetch and clean a page into reader HTML
  retention.ts        pruneReader and mark compaction
  workers.ts          worker handler map
client/reader/
  theme.ts, api.ts, outbox.ts, useStories.ts, usePrepareAhead.ts,
  marking.ts, Landing.tsx, MenuPopup.tsx, PhonePager.tsx,
  DesktopPager.tsx, StoryCardView.tsx, ReaderView.tsx
client/pages/HomePage.tsx (rewritten), GroupsPage.tsx, SettingsPage.tsx, RedirectHome.tsx
scripts/reader/check-feeds.ts, image-spike.ts, survey-reader.ts, live-check.ts
tests/unit/reader/*.test.ts, tests/unit/reader/fixtures/*
tests/e2e/reader-phone.spec.ts, reader-desktop.spec.ts
```

---

### Task 1: ugly-app ships `.wasm` modules to Workers and Node dev

The Workers build bundles one `worker.js` and the upload sends only that part
([buildWorkers.ts](../../../../ugly-app/src/cli/buildWorkers.ts) ~line 269,
[cloudflare.ts](../../../../ugly-app/src/cli/publish/providers/cloudflare.ts) ~line 2060).
Cloudflare refuses `WebAssembly.compile` on raw bytes at runtime, so WASM must ship as a
module part. This task is in the `ugly-app` repo; read its `AGENTS.md` first.

**Files (ugly-app):**
- Modify: `src/cli/buildWorkers.ts` (esbuild plugin for `*.wasm`)
- Modify: `src/cli/publish/providers/cloudflare.ts` (upload extra module parts)
- Modify: the Node dev server's module loading (wherever `ugly-app dev` starts the server)
- Create: a `declare module '*.wasm'` type that ships with the package
- Test: colocated tests next to each changed file

**Interfaces:**
- Produces: in app server code, `import mod from '<pkg>/<path>.wasm'` evaluates to a
  `WebAssembly.Module` both in the Workers build and under `ugly-app dev` (Node), and is
  typed as `WebAssembly.Module`.

- [ ] **Step 1: Write failing tests**
  - `buildWorkers` on a fixture entry that imports `./add.wasm`: output directory contains
    `worker.js` plus the `.wasm` file, and `worker.js` imports it by its relative name.
  - The upload form built for that output has a part named after the `.wasm` file with type
    `application/wasm`, alongside `worker.js` (`application/javascript+module`).
  - Node: importing the fixture `add.wasm` through the dev loader yields a
    `WebAssembly.Module` whose instance's `add(2, 3) === 5`.
- [ ] **Step 2: Run them and see them fail** (`pnpm test -- <files>`).
- [ ] **Step 3: Implement.** esbuild: resolve `*.wasm` as external, copy the file next to
  `worker.js`, keep the import. Publish: append each `.wasm` in the output dir as its own
  part. Node: register a module hook that returns `new WebAssembly.Module(readFileSync(p))`
  as the default export. Run the Workers adapter suite (`vitest.workers.config.ts`) as well.
- [ ] **Step 4: Run `pnpm test`, `pnpm run test:parity`, `pnpm run lint`, `pnpm run build`;
  all pass** (known flakes: see memory "ugly-app's suite reds out on timeouts").
- [ ] **Step 5: Commit, push, release.** Release from a clean worktree with the ignored
  `pnpm-lock.yaml` copied in; first compare npm's latest with `HEAD` so no shipped fix is
  dropped; `preversion` runs an LLM README rewrite, set `SKIP_README=1`. Wait until the
  `.tgz` itself downloads (`npm view` lists a version before its tarball exists).
- [ ] **Step 6: Bump ugly-news.** In the ugly-news worktree: `pnpm add ugly-app@<new>`
  (exact). Confirm `git diff package.json tsconfig.json` shows only the version line and the
  lockfile; `pnpm run typecheck && pnpm test && pnpm run build:workers` pass. Commit.

---

### Task 2: Picture codec and the memory spike (gate)

**Files:**
- Create: `server/reader/imageSize.ts`, `server/reader/codec.ts`, `server/reader/codec-wasm.ts`
- Create: `scripts/reader/image-spike.ts`
- Test: `tests/unit/reader/imageSize.test.ts`, `tests/unit/reader/codec.test.ts`
- Modify: `package.json` (add `@jsquash/jpeg`, `@jsquash/png`, `@jsquash/webp`, `@jsquash/resize`)

**Interfaces:**
- Produces:
  - `imageSize(bytes: Uint8Array): { type: 'jpeg'|'png'|'webp'|'gif'; width: number; height: number; animated: boolean } | null`
  - `interface ImageCodec { decode(bytes: Uint8Array, type: 'jpeg'|'png'|'webp'): Promise<ImageData>; resize(img: ImageData, width: number, height: number): Promise<ImageData>; encodeWebp(img: ImageData, quality: number): Promise<Uint8Array> }`
  - `MAX_PIXELS: number` (set from the spike; start at `16_000_000`)
  - `convertPicture(codec: ImageCodec, bytes: Uint8Array, opts: { maxWidth: 1200; quality: number }): Promise<{ kind: 'webp'; bytes: Uint8Array; width: number; height: number } | { kind: 'original'; width: number; height: number } | { kind: 'reject'; reason: 'unknown-type'|'too-large'|'decode-failed' }>`
  - `wasmCodec(): Promise<ImageCodec>` in `codec-wasm.ts`, initialising each `@jsquash`
    module with the `WebAssembly.Module` imported per Task 1.

- [ ] **Step 1: Write failing tests**

```ts
it('reads jpeg, png, webp and gif sizes from header bytes', ...) // small real fixtures
it('flags an animated gif', ...)
it('returns null for html served as an image', () => expect(imageSize(utf8('<html>'))).toBeNull())
it('rejects pictures over the pixel limit before decoding', async () => {
  const codec = fakeCodec(); // decode throws if called
  const r = await convertPicture(codec, jpegHeader(9000, 7000), { maxWidth: 1200, quality: 75 });
  expect(r).toEqual({ kind: 'reject', reason: 'too-large' });
});
it('never upscales', ...)   // 800 px wide source: resize not called, output width 800
it('scales to 1200 wide keeping the ratio', ...) // 2400x1600 -> resize(1200, 800)
it('keeps animated gifs as the original', ...)    // kind 'original', decode not called
```

- [ ] **Step 2: Run them and see them fail** (`pnpm vitest run tests/unit/reader/imageSize.test.ts tests/unit/reader/codec.test.ts`).
- [ ] **Step 3: Implement** the three files. `convertPicture` checks `imageSize` first and
  never decodes past `MAX_PIXELS`.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Run the spike.** `scripts/reader/image-spike.ts` fetches the lead picture
  of 40 recent stories from the catalog (include xkcd, SMBC, Uncrate, Bring a Trailer and a
  few 20+ megapixel photos), runs `convertPicture` with `wasmCodec()` inside the Workers
  runtime (miniflare, as ugly-app's `vitest.workers.config.ts` does), and prints per
  picture: source bytes and pixels, output bytes, ms, and peak WASM memory
  (`memory.buffer.byteLength` after each step). Save the comic outputs to
  `/private/tmp/…/scratchpad` and look at them at full width.
- [ ] **Step 6: Decide and record.** Set `MAX_PIXELS` so peak memory stays under 100 MB.
  Add a "Measured" paragraph to the spec's background section with median and worst time,
  peak memory and output size. **Gate:** if median conversion exceeds 2 s of CPU or any
  picture under 12 MP will not fit in 100 MB, stop and report to the owner before Task 10.
- [ ] **Step 7: Commit** the code, tests, script and spec paragraph.

---

### Task 3: Remove the old app

**Files:**
- Rewrite: `client/pages/HomePage.tsx` to a plain placeholder ("The new reader is being built.") until Task 14
- Delete: `client/pages/{ArticlePage,ClusterPage,BlindspotPage,SatireDeskPage,UglyTakePage,PodcastPage,ArchivePage,SearchPage,ExtensionPage}.tsx`, `client/podcast/`, `client/newsUi.tsx`
- Delete: `server/news/*` except `d1-retry.ts`, `db.ts`, `queue.ts` (move those three to
  `server/reader/`), `shared/news/*` except `schemas.ts` (kept for legacy collections),
  `shared/news/requests.ts` and its spread in `shared/api.ts`
- Delete: tests of deleted modules; `tests/integration/clusterPipeline.ts`
- Create: `client/pages/RedirectHome.tsx`
- Modify: `shared/cron.ts`, `server/workers.ts`, `server/index.ts`, `shared/pages.ts`,
  `client/allPages.ts`, `shared/collections.ts` (comments only), `package.json`

**Interfaces:**
- Produces: `shared/cron.ts` exports `HOURLY = '7 * * * *'` and `DAILY = '0 10 * * *'`;
  `cronTasks` is empty of news workers (later tasks add reader workers).
  `server/reader/{d1-retry,db,queue}.ts` keep their current exports (`withD1Retry`,
  `NewsDb` renamed `ReaderDb`, `enqueueTask`).

- [ ] **Step 1: Write the failing test** `tests/unit/reader/no-ai.test.ts`: walks every file
  under `server/` and `shared/` and fails if any imports `textGen`, `imageGen`, `embed`,
  `vectorize`, `franc`, or a module path containing `/news/ai`.
- [ ] **Step 2: Run it; it fails** on the old modules.
- [ ] **Step 3: Delete and rewire.** Old collections stay defined in `shared/collections.ts`
  so no migration drops their tables; mark them `// legacy, read by nothing`. Route keys
  `article/:id`, `story/:id`, `blindspot`, `ugly-takes`, `ugly-take/:id`, `podcast`,
  `archive`, `search`, `extension` stay in `shared/pages.ts` and map to `RedirectHome`,
  which replaces the URL with `''`. Remove dependencies no longer imported anywhere
  (check `franc-min`, `three`, `@types/three`, `lru-cache`, `yjs` with grep first).
  Extension source and build scripts stay; run `pnpm run test:extension`, and if it fails
  only because the server endpoints are gone, delete that spec and the script.
- [ ] **Step 4: `no-ai.test.ts` passes; `pnpm run typecheck`, `pnpm test`, `pnpm run lint`,
  `pnpm run build:workers` pass.** `pnpm run db:schema-status` shows no drift.
  Note: Task 9 wants the SQLite test approach from `tests/unit/news/d1-index-migration.test.ts`;
  move it to `tests/unit/reader/` instead of deleting it if it still applies.
- [ ] **Step 5: Commit** ("Remove the AI news app ahead of the reader").

---

### Task 4: Catalog and the feed check command

**Files:**
- Move: `docs/superpowers/specs/2026-12-14-reader-catalog.json` to `shared/reader/catalog.json` (leave a one-line pointer in the spec)
- Create: `shared/reader/catalog.ts`, `scripts/reader/check-feeds.ts`
- Test: `tests/unit/reader/catalog.test.ts`
- Modify: `package.json` (script `"reader:check-feeds": "tsx scripts/reader/check-feeds.ts"`)

**Interfaces:**
- Produces:
  - `interface CatalogSite { id: string; name: string; feedUrl: string; siteUrl: string; groupIds: string[]; comic: boolean }`
  - `interface CatalogGroup { id: string; name: string; siteIds: string[] }`
  - `catalog: { groups: CatalogGroup[]; sites: CatalogSite[]; siteById: Map<string, CatalogSite>; groupById: Map<string, CatalogGroup> }`
  - Ids are lowercase slugs of the name (`boing-boing`, `politico`); a site that appears in
    several groups is one site. `comic` is true for sites in the Comics group.

- [ ] **Step 1: Write the failing test**

```ts
it('has the six sites the owner named', () => {
  for (const id of ['boing-boing','politico','uncrate','the-daily-wtf','cool-material','xkcd'])
    expect(catalog.siteById.get(id)).toBeDefined();
});
it('uses Uncrate feedburner and Politico rss.politico.com', () => {
  expect(catalog.siteById.get('uncrate')!.feedUrl).toBe('https://feeds.feedburner.com/uncrate');
  expect(catalog.siteById.get('politico')!.feedUrl).toMatch(/^https:\/\/rss\.politico\.com\//);
});
it('has unique ids and only https feed urls', ...)
it('lists every site in at least one group and every group id resolves', ...)
it('marks xkcd as a comic', () => expect(catalog.siteById.get('xkcd')!.comic).toBe(true));
```

- [ ] **Step 2: Run; it fails.**
- [ ] **Step 3: Implement** `catalog.ts` (derive `siteUrl` from the feed's origin when the
  JSON has none) and `check-feeds.ts`: fetches every feed with `parseFeed` from Task 5
  (write this script after Task 5 if you work in order), 8 at a time, and prints one line per
  problem: `dead` (HTTP error or not a feed), `empty` (no items), `stale` (newest item older
  than 30 days), plus a total. Exit code 1 if anything is dead.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Commit.**

---

### Task 5: Feed parsing, sanitising and guarded fetch

**Files:**
- Create: `server/reader/safeFetch.ts`, `server/reader/parseFeed.ts`, `server/reader/sanitize.ts`
- Test: `tests/unit/reader/{safeFetch,parseFeed,sanitize}.test.ts`
- Fixtures: `tests/unit/reader/fixtures/` with real feeds saved on 2026-12-14 (Boing Boing,
  Politico, Uncrate feedburner, Daily WTF, Cool Material, xkcd) plus fresh copies of
  Slashdot (RSS 1.0), Deutsche Welle (RSS 1.0) and an Atom feed with `type="html"` nodes.
  Copies from the planning session may still be at
  `/private/tmp/claude-502/s/017073815824/scratchpad/f_*`; otherwise fetch them.

**Interfaces:**
- Produces:
  - `safeFetch(url: string, opts: { timeoutMs: number; maxBytes: number; headers?: Record<string, string> }): Promise<{ status: number; url: string; headers: Headers; bytes: Uint8Array }>`; throws `UnsafeUrlError` or `TooLargeError`.
  - `isPublicHttpUrl(url: string): boolean`
  - `interface ParsedItem { guid: string; url: string | null; title: string; author: string | null; publishedAt: number | null; html: string; imageUrl: string | null }`
  - `parseFeed(xml: string, feedUrl: string, now: number): ParsedItem[]`; throws `NotAFeedError`.
  - `sanitizeHtml(html: string, baseUrl: string): string`, `plainText(html: string): string`, `wordCount(html: string): number`

- [ ] **Step 1: Write failing tests**

```ts
// parseFeed
it('reads RSS 1.0 (rdf:RDF) items', () => expect(parse('slashdot.xml').length).toBeGreaterThan(5));
it('keeps items with no text (xkcd, Cool Material)', ...)  // every fixture item returned
it('uses guid as the link when there is no <link> (Uncrate)', () =>
  expect(parse('uncrate.xml')[0]!.url).toMatch(/^https:\/\/uncrate\.com\//));
it('keeps short English items (Politico: all 30)', () => expect(parse('politico.xml')).toHaveLength(30));
it('returns publishedAt null when an item has no date', ...)
it('clamps future dates', () => /* pubDate now+3d */ expect(item.publishedAt).toBe(now));
it('resolves relative links and image urls against the feed url', ...)
it('reads Atom {#text} title and summary nodes', ...)
it('takes the image from media:content, media:thumbnail, enclosure, then the first <img>', ...)
it('ignores tracking-pixel images', ...)
it('throws NotAFeedError for an HTML page', ...)
// sanitize
it('drops script, style, iframe, on* attributes and javascript: links', ...)
it('keeps p, a, img, lists, blockquote, pre, code, table, figure, h2-h6', ...)
it('adds rel="noopener noreferrer" target="_blank" to links and loading="lazy" referrerpolicy="no-referrer" to images', ...)
it('removes "Read the rest" and feedflare junk', ...)
// safeFetch
it('rejects localhost, private, link-local and non-http addresses', ...)
it('rechecks each redirect and rejects one to a private address', ...)
it('stops after 5 redirects', ...)
it('throws TooLargeError past maxBytes', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** `parseFeed` uses fast-xml-parser with the existing
  `isArray` set plus RSS 1.0 (`rdf:RDF.item` beside `channel`). guid falls back to link,
  then to title+date. A guid that is an absolute http(s) URL serves as the link when there
  is none. Sanitise with cheerio against an allowlist. `safeFetch` uses
  `redirect: 'manual'`, rejects literal private/loopback/link-local IPs, `localhost`,
  `*.local`, `*.internal`, and streams the body with a byte counter.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Commit.**

---

### Task 6: Collections and the importer

**Files:**
- Create: `shared/reader/schemas.ts`, `shared/reader/types.ts`, `server/reader/select.ts`, `server/reader/ingest.ts`, `server/reader/workers.ts`
- Modify: `shared/collections.ts`, `shared/cron.ts`, `server/workers.ts`, `server/index.ts`
- Generated: migration from `pnpm run db:schema-gen` (fix any `REPLACE_ME`)
- Test: `tests/unit/reader/{select,ingest}.test.ts`

**Interfaces:**
- Consumes: `parseFeed`, `sanitizeHtml`, `wordCount`, `safeFetch` (Task 5); `catalog` (Task 4); `withD1Retry`, `enqueueTask` (Task 3).
- Produces collections (all `db: d1`, not public, not trackable):
  - `readerStory` `_id = ${siteId}_${hash(guid)}`: `siteId, guidHash, urlHash, url, title, author: string|null, publishedAt: number, firstSeenAt: number, feedHtml, feedFullText: boolean, imageSrc: string|null, imageKey: string|null, imageW: number|null, imageH: number|null, imageState: 'none'|'todo'|'pending'|'ready'|'failed', articleHtml: string|null, articleState: 'feed'|'todo'|'pending'|'full'|'preview', prepareAt: number|null`. Indexes `{siteId:1, publishedAt:-1}`, `{urlHash:1}`, `{publishedAt:1}`.
  - `readerFeed` `_id = siteId`: `feedUrl, etag: string|null, lastModified: string|null, nextCheckAt, lastOkAt: number|null, failingSince: number|null, lastError: string|null, lastItemAt: number|null, dayKey: string, dayCount: number`.
  - `readerUserSite` `_id = u_${hash(feedUrl)}`: `feedUrl, siteUrl, name`.
  - (`readerPrefs`, `readerMarkBatch`, `readerSaved` are added in Tasks 7 and 8.)
- Produces functions:
  - `selectNewItems(items: ParsedItem[], o: { existingGuidHashes: Set<string>; existingUrlHashes: Set<string>; dayCount: number; now: number }): ParsedItem[]` (newest first, at most `25 - dayCount`, none older than 30 days)
  - `nextCheckDelayMs(postsPerDay: number): number` (1 h if ≥ 2/day, 3 h if ≥ 0.3, else 6 h)
  - `ingestFeed(db: ReaderDb, site: { id: string; feedUrl: string }, now: number, fetcher = safeFetch): Promise<{ status: 'ok'|'not-modified'|'failed'; saved: number; error?: string }>`
  - Workers: `readerHourly` (schedule `HOURLY`) enqueues `readerFeedBatch { siteIds: string[] }` in chunks of 10 for every built-in site and every user site with a follower whose `nextCheckAt <= now`; `readerFeedBatch` runs `ingestFeed` 4 at a time.

- [ ] **Step 1: Write failing tests**

```ts
// select
it('keeps at most 25 per day, newest first', () =>
  expect(selectNewItems(items(40), base).length).toBe(25));
it('counts stories already saved today', () =>
  expect(selectNewItems(items(40), { ...base, dayCount: 20 }).length).toBe(5));
it('skips items older than 30 days', ...)
it('skips known guids and known urls', ...)
it('a republished item with a new guid is not saved again', ...) // same url, new guid
it('checks busy feeds hourly and quiet ones every 6 hours', () => {
  expect(nextCheckDelayMs(10)).toBe(3_600_000); expect(nextCheckDelayMs(0.1)).toBe(21_600_000);
});
// ingest (stub db as in tests/unit/news/rss-atom-shapes.test.ts, stub fetcher)
it('sends If-None-Match and If-Modified-Since and stops on 304', ...)
it('stores the first-seen time for undated items', ...)
it('marks feedFullText when the feed text has 150+ words', ...)
it('sets imageState todo when the item has a picture, none otherwise', ...)
it('records failingSince on the first failure and clears it on success', ...)
it('a broken feed does not stop the batch', ...) // readerFeedBatch with one throwing site
it('resets dayCount when the UTC day changes', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement**, then `pnpm run db:schema-gen`, fix `REPLACE_ME`s,
  `pnpm run db:migrate` locally. The URL hash is of the link with the fragment, `utm_*`
  and trailing slash removed.
- [ ] **Step 4: Tests pass. Run the importer once locally** for the six named sites (a tsx
  script or the dev server's job runner) and confirm stories land for all six, xkcd and
  Cool Material included.
- [ ] **Step 5: Commit.**

---

### Task 7: Groups, sites and adding a site

**Files:**
- Create: `shared/reader/subscriptions.ts`, `server/reader/prefs.ts`, `server/reader/discover.ts`, `shared/reader/requests.ts`
- Modify: `shared/reader/schemas.ts`, `shared/collections.ts`, `shared/api.ts`, `server/workers.ts`, `server/index.ts`
- Test: `tests/unit/reader/{subscriptions,discover}.test.ts`

**Interfaces:**
- Produces:
  - Collection `readerPrefs` `_id = userId`: `userId, groups: string[], siteOn: string[], siteOff: string[], mySites: string[], onboarded: boolean`.
  - `type PrefsOp = { op: 'subscribe'|'unsubscribe'; groupId: string } | { op: 'siteOn'|'siteOff'; siteId: string } | { op: 'onboarded' }`
  - `activeSiteIds(p: Prefs, groups: Map<string, CatalogGroup>): Set<string>` = sites of subscribed groups ∪ `siteOn` ∪ `mySites`, minus `siteOff`
  - `applyPrefsOp(p: Prefs, op: PrefsOp, groups): Prefs`
  - `discoverFeed(address: string, fetcher = safeFetch): Promise<{ feedUrl: string; name: string; siteUrl: string; preview: ParsedItem[] } | { error: 'no-feed' | 'unreachable' }>`
  - Endpoints (authReq): `readerPrefsGet() -> { prefs, userSites: UserSite[], failing: { siteId: string; since: number }[] }`, `readerPrefsSet({ ops: PrefsOp[] }) -> { prefs }`, `readerSiteAdd({ address }) -> { site, preview } | { error }` (rate limit 10/min).

- [ ] **Step 1: Write failing tests**

```ts
it('subscribing turns on every site in the group', ...)
it('a site turned off stays off after resubscribing to its group', ...)
it('a site later added to a subscribed group is on unless turned off', ...)
it('unsubscribing hides the group but keeps sites turned on individually or in another subscribed group', ...)
it('turning on a site no subscribed group contains adds it to siteOn; one already covered only leaves siteOff', ...)
it('caps user-added sites at 100', ...)
it('finds the feed from <link rel="alternate"> on a page', ...)
it('tries /feed, /rss, /feed.xml, /atom.xml, /index.xml when the page has no link', ...)
it('accepts a pasted feed address directly', ...)
it('returns no-feed for a page with none', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** `failing` lists sites whose `failingSince` is more than 7 days
  ago. Adding a site writes `readerUserSite` (shared by everyone who adds the same feed),
  pushes it to `mySites`, and runs `ingestFeed` once so it has stories at once.
- [ ] **Step 4: Tests pass; schema-gen and migrate.**
- [ ] **Step 5: Commit.**

---

### Task 8: Read marks and saved stories

**Files:**
- Create: `shared/reader/marks.ts`, `server/reader/marks.ts`
- Modify: `shared/reader/schemas.ts`, `shared/reader/requests.ts`, `shared/collections.ts`, wiring files
- Test: `tests/unit/reader/marks.test.ts`

**Interfaces:**
- Produces:
  - Collection `readerMarkBatch`: `userId, ops: MarkOp[], at: number`, index `{userId:1}`. `type MarkOp = { s: string; r: boolean; at: number }` (`at` is the client's time of the action).
  - Collection `readerSaved` `_id = ${userId}_${storyId}`: `userId, storyId, savedAt`, indexes `{userId:1}`, `{storyId:1}`.
  - `mergeMarks(batches: { ops: MarkOp[] }[]): Map<string, { read: boolean; at: number }>` (latest `at` wins; a tie goes to read)
  - `readIdsFor(db, userId): Promise<Set<string>>`
  - `compactMarks(db, userId, now): Promise<void>` (one batch per user, ops older than 30 days dropped)
  - Endpoints (authReq): `readerMark({ ops: MarkOp[] (max 500) }) -> { ok: true }` appends one batch row; `readerSave({ storyId, saved: boolean }) -> { saved }`.

- [ ] **Step 1: Write failing tests**

```ts
it('two devices marking different stories at once both count', ...)   // two batches, union
it('a later unread beats an earlier read and vice versa', ...)
it('one mark call writes one row however many ops it carries', ...)  // stub db counts setDoc
it('compaction keeps the merged result and drops ops older than 30 days', ...)
it('saving twice keeps one row; unsaving deletes it', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Tests pass; schema-gen and migrate.**
- [ ] **Step 5: Commit.**

---

### Task 9: Listing and reading stories

**Files:**
- Create: `server/reader/stories.ts`, `shared/reader/layout.ts`
- Modify: `shared/reader/requests.ts`, `shared/reader/types.ts`, wiring files
- Test: `tests/unit/reader/{stories,layout}.test.ts`

**Interfaces:**
- Consumes: `activeSiteIds`, `readIdsFor`, collections from Tasks 6 to 8.
- Produces:
  - `type StoryLayout = 'comic' | 'visual' | 'news'`
  - `interface StoryCard { id: string; siteId: string; siteName: string; title: string; url: string; author: string | null; publishedAt: number; snippet: string; image: { src: string; w: number | null; h: number | null } | null; imageState: 'none'|'pending'|'ready'|'failed'; layout: StoryLayout; read: boolean; saved: boolean }`
  - `interface StoryFull extends StoryCard { html: string; source: 'feed' | 'article'; previewOnly: boolean }`
  - `storyLayout(s: { comic: boolean; hasImage: boolean; words: number }): StoryLayout` (comic site with a picture → comic; picture and under 80 words → visual; else news)
  - Endpoints (req, so signed-out visitors can browse):
    - `readerStories({ filter: 'unread'|'read'|'saved'; groupIds: string[]; cursor?: { publishedAt: number; id: string }; limit?: number (≤ 60, default 40) }) -> { stories: StoryCard[]; nextCursor: {…} | null; unreadCount: number }`. Signed out: `groupIds` must be non-empty, every story counts as unread, `read`/`saved` filters return nothing.
    - `readerStory({ storyId }) -> StoryFull | null`. `articleHtml` is returned only to signed-in users; others get the feed text and `previewOnly` as if no article existed.

- [ ] **Step 1: Write failing tests**

```ts
it('lists newest first across the active sites only', ...)
it('filters to the chosen groups', ...)
it('unread excludes ids the merged marks say are read; read lists them', ...)
it('the same url from two feeds appears once', ...) // urlHash dedupe at read time too
it('pages with a stable cursor and no repeats', ...)
it('signed-out callers never get article text', ...)
it('a story with feed text only and a failed article fetch says previewOnly', ...)
it('storyLayout: xkcd is comic, a picture with 40 words is visual, a 600-word piece is news', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** the listing as one raw SQL statement through
  `getAdapter().sqlite` (D1 allows 100 bound parameters, so pass site ids and read ids as
  single JSON parameters read with `json_each`), ordered by `publishedAt DESC, _id DESC`.
  Snippet is `plainText(feedHtml)` cut to 280 characters at a word boundary. Picture `src`
  is the R2 URL when `imageKey` is set, otherwise `imageSrc` (only when state is not
  `failed`).
- [ ] **Step 4: Tests pass.** Tests run the SQL against a real SQLite (better-sqlite3 via
  the Node adapter, or the same approach existing D1 tests use: see
  `tests/unit/news/d1-index-migration.test.ts` in git history; Task 3 deletes it).
- [ ] **Step 5: Commit.**

---

### Task 10a: ugly-app exposes the Cloudflare Images binding

Owner's decision (2026-12-14): pictures use the Images binding. ugly-app's deploy already binds
`IMAGES` on every Worker (`orchestrator.ts`, `cloudflare.IMAGES_BINDING`), but server code
cannot reach it. Done in `../.worktrees/ugly-app/wasm` like Task 1 (release, poll the tarball,
`pnpm add ugly-app@<exact>` here).

**Files (ugly-app):**
- Modify: `src/server/adapter/types.ts` (`images?: ImagesAdapter` on `ServerAdapter`),
  `src/server/adapter/workers/cf-types.ts` (`IMAGES?` on `WorkersEnv`), the Workers adapter
  (wrap `env.IMAGES`), `src/server/index.ts` (export the type)
- Test: a Workers adapter test with a fake `IMAGES` binding

**Interfaces:**
- Produces, from `'ugly-app/server'`:
  ```ts
  interface ImagesAdapter {
    info(bytes: Uint8Array): Promise<{ width: number; height: number; format: string } | null>;
    toWebp(bytes: Uint8Array, o: { maxWidth: number; quality: number }):
      Promise<{ bytes: Uint8Array; width: number; height: number }>;
  }
  ```
  `getAdapter().images` is set on Workers when `env.IMAGES` exists and `undefined` on Node.
  `toWebp` never upscales (`fit: 'scale-down'`), throws on any binding error (including
  9422, the free limit), and reads the output size with `info` on the result.

- [ ] Tests (fake binding): `toWebp` passes width, `scale-down`, `image/webp` and quality;
  returns bytes and size; a binding error rejects; Node adapter has no `images`.
- [ ] Implement, build, lint, release, bump ugly-news, typecheck ugly-news.

---

### Task 10: Preparing stories ahead (pictures and articles)

**Files:**
- Create: `server/reader/prepare.ts`, `server/reader/article.ts`
- Modify: `shared/reader/requests.ts`, `shared/cron.ts` (worker `readerPrepareStory { storyId }`, timeout 60 s), wiring files
- Test: `tests/unit/reader/{prepare,article}.test.ts`

**Interfaces:**
- Consumes: `getAdapter().images` / `ImagesAdapter` (Task 10a); `convertPicture`, `ImageCodec`, `wasmCodec` (Task 2, now the fallback); `safeFetch`, `sanitizeHtml`, `wordCount` (Task 5); `READER_PICTURE_BUCKET` / key prefix (Task 11).
- Produces:
  - Endpoint (req, rate limit 60/min): `readerPrepare({ storyIds: string[] (max 12) }) -> { states: { id: string; imageState; image: StoryCard['image']; articleState }[] }`. Marks `todo` items `pending` with `prepareAt = now` and enqueues one job each; a `pending` item whose `prepareAt` is over 2 minutes old is retried. Article work is only queued for signed-in callers.
  - `prepareStory(db, storyId, deps: { images?: ImagesAdapter; codec: () => Promise<ImageCodec>; fetcher; storage }): Promise<void>`: picture via `safeFetch` (15 MB, 10 s). Animated GIFs keep the publisher address as before. Otherwise `images.toWebp` (maxWidth 1200, quality 80, 90 for comic sites) when `deps.images` is set; when it is unset or throws, fall back to `convertPicture` (its 9 MP limit applies), logging the binding error once per job; `webp` → R2 `public` key `reader/img/${storyId}.webp`; `original` (GIF) → keep `imageSrc`, store size; `reject` or error → `failed`. Article when `articleState === 'todo'`: `fetchArticle` → `full` or `preview`.
  - `fetchArticle(url: string, fetcher = safeFetch): Promise<{ html: string } | null>` (null when blocked, not HTML, or under 150 words after cleaning)

- [ ] **Step 1: Write failing tests**

```ts
it('unknown story ids are skipped', ...)
it('does not enqueue twice for a story already pending under 2 minutes', ...)
it('stores a webp in R2 and sets imageKey, imageW, imageH', ...)   // fake codec + fake storage
it('uses the Images binding when present and never calls the codec', ...)
it('falls back to the codec when the binding throws (9422)', ...)
it('a 403 picture marks the story failed so the client shows the text layout', ...)
it('rejects pictures over the pixel limit before decoding', ...)   // via convertPicture
it('keeps animated gifs at the publisher address', ...)
it('only signed-in callers queue article work', ...)
it('fetchArticle keeps paragraphs, pictures, links, lists, quotes, code and tables', ...) // fixture page
it('fetchArticle returns null for a 403 and for a cookie-wall page under 150 words', ...)
```

- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** Article extraction: JSON-LD `articleBody` when it has 150+
  words, otherwise the first of `article`, `[itemprop=articleBody]`, `.entry-content`,
  `.post-content`, `main` with nav/aside/share/comments/ads removed (the old
  `extractWithArticleTag` list is a starting point), then `sanitizeHtml`.
- [ ] **Step 4: Tests pass. Locally,** call `readerPrepare` for 10 real stories (xkcd,
  Uncrate, Boing Boing included) and look at the WebP files in local storage.
- [ ] **Step 4b: Add `scripts/reader/picture-count.ts`:** stories with a stored picture, grouped by
  month first seen, for the monthly cost check in the spec.
- [ ] **Step 5: Commit.**

---

### Task 11: Daily clean-up

**Files:**
- Create: `server/reader/retention.ts`
- Modify: `shared/cron.ts` (`readerDaily` on `DAILY`, `readerDailyStep { round }`), `server/reader/workers.ts`
- Test: `tests/unit/reader/retention.test.ts`

**Interfaces:**
- Produces: `pruneReader(o: { exec: SqliteExec; storage: { delete(bucket, key): Promise<void> }; now: number; batchSize?: number (200); maxBatches?: number (60) }): Promise<{ done: boolean }>`. Deletes `readerStory` rows with `firstSeenAt` older than 30 days that are not in `readerSaved`, deleting their R2 picture first; then compacts mark batches for users with more than one batch. Continuation and round cap as the old `pruneAndContinue` did (`MAX_PRUNE_ROUNDS = 60`).

- [ ] **Step 1: Write failing tests**

```ts
it('deletes stories and pictures older than 30 days', ...)
it('keeps saved stories and their pictures', ...)
it('stops after maxBatches and reports done: false', ...)
it('retries a transient D1 error', ...)
```

- [ ] **Step 2: Run; they fail.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Pass.** - [ ] **Step 5: Commit.**

---

### Task 12: ugly-app `Pager` grows what the reader needs

`CLAUDE.md` forbids custom carousels, and today's `Pager`
(`ugly-app/src/client/components/Pager.tsx`) takes all items up front, has no index
callback and no vertical wheel paging. Extend it at the source, release, and bump, as in
Task 1 steps 5 and 6. Existing props keep working.

**Interfaces (ugly-app):**
- New optional `PagerProps`: `index?: number` (controlled), `onIndexChange?: (next: number, prev: number) => void`, `count?: number` with `renderItem?: (i: number) => ReactElement` (only the current page and its neighbours mount), `orientation?: 'horizontal' | 'vertical'`, `wheelPaging?: boolean`.
- Wheel paging ports the mockup's `onWheel` (`Desktop.dc.html`, quiet 140 ms, lock 450 ms): every mouse-wheel notch turns one page; one trackpad flick turns one page. Arrow keys, Page Up, Page Down and Space page when focused.

- [ ] **Step 1: Failing tests** (ugly-app's client test setup): `six mouse-wheel notches turn six pages` (deltaMode 1, 30 ms apart), `one trackpad flick turns one page` (40 events of 8 px over 600 ms), `onIndexChange reports swipes both ways`, `renderItem mounts at most three pages`, `existing items-based usage is unchanged`.
- [ ] **Step 2: Fail.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Pass, plus ugly-app lint and build.** - [ ] **Step 5: Release and bump ugly-news; commit both.**

---

### Task 12b: Pictures filed by story date

Owner's suggestion (2026-12-14): key pictures by the story's date so the daily clean-up removes
whole day folders, including pictures written after their story row was deleted.

**Files:**
- ugly-app (same release as Task 12): `StorageAdapter.list?(bucket, prefix, cursor?)`
  returning `{ keys: string[]; cursor: string | null }` on Node (local files) and Workers (R2
  `list({ prefix, cursor })`), with tests.
- ugly-news: `server/reader/pictureBucket.ts` (`pictureKey(storyId, publishedAt)` =
  `reader/img/YYYY-MM-DD/${storyId}.webp`, UTC date of `publishedAt`), `server/reader/prepare.ts`
  (use it), `server/reader/retention.ts`, `tests/unit/reader/{prepare,retention}.test.ts`.

**Interfaces:**
- Retention: story rows are deleted without touching pictures. A second phase lists the day
  folders under `reader/img/` older than 31 days (one day of slack), deletes every key in them
  except pictures of saved stories (one `readerSaved` lookup per folder), within the same
  deadline and batch budget. Old undated keys `reader/img/<id>.webp` are swept the same way.
- Saved stories keep their pictures in their day folder.

- [ ] Tests: dated key from publishedAt; a folder 32 days old is emptied except a saved story's
  picture; a 29-day folder is untouched; a picture whose row is already gone is still removed;
  the deadline still returns done:false.
- [ ] Implement, release ugly-app with Task 12, bump, full test, typecheck, lint, commit.

---

### Task 13: Client foundation (theme, data, marking)

**Files:**
- Create: `client/reader/{theme.ts,api.ts,outbox.ts,useStories.ts,usePrepareAhead.ts,marking.ts}`
- Test: `tests/unit/reader/{outbox,marking,layout-spreads}.test.ts`
- Modify: `shared/reader/layout.ts` (add `packSpreads`)

**Interfaces:**
- Produces:
  - `theme.ts`: the color tokens from Global Constraints for light and dark (dark via `prefers-color-scheme`), font stacks, and a font `<link>` for Schibsted Grotesk and Literata.
  - `createOutbox(o: { send: (ops: MarkOp[]) => Promise<void>; storage: Storage; key: 'reader-outbox' }): { add(op: MarkOp): void; flush(): Promise<void> }`. Ops persist to `localStorage` immediately, flush every 3 s, on `visibilitychange` to hidden, and on load; sent ops are removed only after `send` resolves.
  - `phoneMarks(from: number, to: number, list: StoryCard[]): string[]` (index −1 is the landing page; only moving forward by one past a story marks it)
  - `desktopMarks(from: number, to: number, spreads: Spread[], keptUnread: Set<number>): string[]`
  - `type Spread = { template: 'one'|'two'|'three'|'four'; cards: StoryCard[] }`; `packSpreads(cards: StoryCard[]): Spread[]`
  - `useStories(filter, groupIds)`: loads pages of 40, keeps the session list stable (nothing removed while reading), exposes `markRead(ids)`, `markUnread(id)`, `toggleSave(id)`.
  - `usePrepareAhead(list, index)`: calls `readerPrepare` for the next 10 not yet requested, re-polls `pending` ids every 2 s up to 5 times, and merges returned states into the list.

- [ ] **Step 1: Write failing tests**

```ts
it('outbox survives a reload before flushing', ...)        // new outbox on same storage sends old ops
it('outbox keeps ops when send fails', ...)
it('swiping forward past a story marks only that story', () =>
  expect(phoneMarks(2, 3, list)).toEqual([list[2]!.id]));
it('moving back, landing to first story and filter changes mark nothing', ...)
it('turning a desktop page marks every story on it unless kept unread', ...)
it('packSpreads never puts more than four on a page and keeps order', ...)
it('a tall comic gets a page to itself', ...)              // h/w > 0.8
```

- [ ] **Step 2: Run; they fail.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Pass.** - [ ] **Step 5: Commit.**

---

### Task 14: Phone screens

Match `Main.dc.html` in the mockup. The story pager is the framework `Pager` from Task 12
(`count`/`renderItem`, `onIndexChange` feeding `phoneMarks`); the menu popup and the
reader view open with `openPopup`; the full-screen story applies the safe-area insets.

**Files:**
- Create: `client/reader/{Landing,MenuPopup,PhonePager,StoryCardView,ReaderView}.tsx`
- Modify: `client/pages/HomePage.tsx` (the reader)
- Test: `tests/e2e/reader-phone.spec.ts`

**Behaviour to build (from the spec):** landing page with stories-waiting count,
Unread / Read / Saved, group filters (several at once); a swipe either way from the landing
page opens the first story; full-screen stories, finger left = next, right = previous,
back from the first returns to landing; scrolling inside a story reads the full text;
Mixed layouts from `story.layout`; a picture still `pending` shows the headline on the
cobalt background; subtle menu button top left opens the landing page as a popup
(changing a filter jumps to the first match; link to groups); save button top right;
"See original" opens the publisher page in a new tab; "This site only shares a preview."
when `previewOnly`; mark unread from the story. Signed-out visitors see built-in groups and
a sign-in prompt where saving or read marks would be.

- [ ] **Step 1: Write the failing e2e test** (Playwright, phone viewport 390×844, a test
  account via `testAccount()` / `auth:create-bot`, never the owner's login; seed 12 stories
  through a test-only fixture route or direct DB writes):
  `swipes through three stories, closes, reopens and sees only unread stories`;
  `swiping back marks nothing`; `menu popup changes the filter to the first match`;
  `a story with a failed picture shows the text layout`.
- [ ] **Step 2: Run it; it fails.** (`pnpm run test:e2e -- reader-phone`, dev server running on its own port.)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: It passes, and `expectClean` from `ugly-app/playwright` reports no
  safe-area violations or overlaps; take phone screenshots and compare them with the mockup by eye.**
- [ ] **Step 5: Commit.**

---

### Task 15: Computer screens

Match `Desktop.dc.html`.

**Files:**
- Create: `client/reader/DesktopPager.tsx`
- Modify: `client/pages/HomePage.tsx` (pick pager by viewport width ≥ 900 px)
- Test: `tests/e2e/reader-desktop.spec.ts`

**Behaviour:** landing page first, then full-height pages of `packSpreads`; one page per
wheel notch or trackpad flick (framework `Pager` with `orientation: 'vertical'` and
`wheelPaging`), plus arrow keys, Page Up, Page Down and Space; turning forward marks the page read (`desktopMarks`); "Keep this page unread";
clicking a story opens `ReaderView` over the page with `openPopup` with Previous, Next, See original, Save
and Close, and marks that story read; same menu popup.

- [ ] **Step 1: Write failing e2e tests:** `six wheel notches move six pages`,
  `turning a page marks its stories read and a kept page stays unread`,
  `reader overlay next and previous move through stories`, `keyboard paging works`.
- [ ] **Step 2: Fail.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Pass, screenshots compared with the mockup.** - [ ] **Step 5: Commit.**

---

### Task 16: Groups, sites, settings and first sign-in

Match `Groups.dc.html`.

**Files:**
- Create: `client/pages/GroupsPage.tsx`, `client/pages/SettingsPage.tsx`
- Modify: `shared/pages.ts` (`groups`, `settings`, both `auth: false` for browsing; actions need sign-in), `client/allPages.ts`, `client/pages/HomePage.tsx` (send a signed-in user with `onboarded: false` to `groups`)
- Test: `tests/e2e/reader-groups.spec.ts`

**Behaviour:** every group with its sites; subscribe/unsubscribe a group; switch any site
on or off; first sign-in opens this page with nothing preselected and a "Start reading"
button that sets `onboarded`; "Add a site" takes a pasted address, shows the latest few
posts as a check, then adds it to My sites, or says plainly that no feed was found;
settings lists My sites, saved stories, and a note on any site failing for over a week
with the date of its last post.

- [ ] **Step 1: Failing e2e:** `first sign-in shows the picker with nothing selected`,
  `subscribing to Comics shows xkcd stories`, `a site turned off stays off after
  resubscribing`, `adding a site by its page address previews and adds it` (use a local
  fixture server for the site).
- [ ] **Step 2: Fail.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Pass.** - [ ] **Step 5: Commit.**

---

### Task 17: Done checks

**Files:**
- Create: `scripts/reader/live-check.ts`, `scripts/reader/survey-reader.ts`
- Create: `docs/superpowers/specs/2026-12-14-reader-survey.md` (output)
- Modify: `package.json` scripts `reader:live-check`, `reader:survey`; `AGENTS.md` (describe the reader, keep the RETIRED note)

- [ ] **Step 1: `pnpm run reader:check-feeds`** and replace or drop dead feeds in
  `shared/reader/catalog.json`; re-run until it exits 0. (Running it again from Cloudflare
  happens only after the owner approves a deploy; note that in the spec.)
- [ ] **Step 2: `pnpm run reader:live-check`** imports the six named sites into the local
  DB and asserts each has a story from the last 7 days (xkcd: last 7 days may be empty
  on a slow week; then last 14), and that every xkcd story has a converted picture at
  its original width.
- [ ] **Step 3: `pnpm run reader:survey`** runs `fetchArticle` on the newest story of every
  catalog site (8 at a time) and writes one row per site to the survey doc: full article,
  preview only, or no stories. Commit the doc.
- [ ] **Step 4: Full gate:** `pnpm run typecheck`, `pnpm run lint`, `pnpm test`,
  `pnpm run test:e2e` (chromium, firefox, webkit), `pnpm run build:workers`. Record any
  known flake with its error text rather than retrying until green.
- [ ] **Step 5: Update the spec status** ("built and verified locally on <date>; not
  deployed"), commit, push, remove the worktrees. Tell the owner what is ready and that
  deploying needs their go-ahead.
