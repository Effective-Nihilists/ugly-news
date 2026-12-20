# Personal re-ranker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Unread list into a ranked feed, served in batches of N, that learns each reader's taste from what they open, read, save and skip.

**Architecture:** Pure scoring and taste-folding live in `server/reader/taste.ts` (no DB). A one-row-per-reader `readerTaste` profile is updated by a new `readerEngage` endpoint, using the 512-d int8 vectors the grouping pass already stores in `readerStoryVec`. `readerStories` (filter `unread`, signed in, `rankFeed !== false`, no cursor) scores the last 48 h of unread stories and returns the best N; the client shows an end-of-batch page and asks for the next batch with the ids it has already shown.

**Tech Stack:** TypeScript, Cloudflare Workers + D1 through ugly-app's TypedDB and raw `SqliteExec`, React client, vitest (node:sqlite for SQL tests, jsdom for DOM).

**Spec:** `docs/superpowers/specs/2026-12-20-top-stories-reranker-design.md`

## Global Constraints

- No new AI calls or AI imports: `tests/unit/reader/no-ai.test.ts` must pass unchanged.
- No text is generated: why tags use only counts, fixed copy and real story titles.
- D1: one row per `readerEngage` call for the profile plus one day-counter row; list ids go in as ONE JSON parameter (`json_each`), never as many bound parameters.
- Every collection has a zod schema; run `npm run db:schema-gen` after adding collections.
- `rankFeed` missing means on; signed-out readers, `read`/`saved` filters and `rankFeed: false` keep today's newest-first list exactly.
- No em dashes in user-facing copy.
- Deploying needs the owner's go-ahead: build and verify locally only.

## Review Focus

1. A reader with no profile (cold start, fewer than 15 positives): the list must still come back, ranked by group size, site prior and recency. Test in Task 4.
2. Stories with no vector (comics, short items, older than 72 h): must still be listed and scored, never dropped. Test in Tasks 2 and 4.
3. A second batch must never repeat a story from the first, even before read marks land. Test in Task 4 (`exclude`).
4. Fewer ranked candidates than N: the batch tops up with older unread stories, newest first, tagged `older`. Test in Task 4.
5. `readerEngage` with story ids whose vector has been pruned, or that do not exist: updates site stats where it can and never throws. Test in Task 3.

---

### Task 1: Reading prefs (`rankFeed`, `batchSize`, `showWhy`)

**Files:**
- Modify: `shared/reader/schemas.ts` (ReaderPrefsSchema), `shared/reader/requests.ts` (PrefsDataSchema, PrefsOpSchema), `shared/reader/subscriptions.ts` (Prefs, PrefsOp, applyOp), `server/reader/prefs.ts` (prefs to data)
- Test: `tests/unit/reader/prefs.test.ts`

**Interfaces:**
- Produces: prefs fields `rankFeed?: boolean` (missing = on), `batchSize?: 20 | 30 | 50` (missing = 30), `showWhy?: boolean` (missing = on); ops `{ op: 'rankFeed', on }`, `{ op: 'showWhy', on }`, `{ op: 'batchSize', size: 20 | 30 | 50 }`; `export const DEFAULT_BATCH = 30` in `shared/reader/subscriptions.ts`.

- [ ] Test: applying each op sets the field; `prefsGet` returns them; missing fields stay absent.
- [ ] Implement, following `groupStories` in every file it appears.
- [ ] Run `npx vitest run tests/unit/reader/prefs.test.ts`: PASS. Commit.

### Task 2: Taste math (pure)

**Files:**
- Create: `server/reader/taste.ts`
- Test: `tests/unit/reader/taste.test.ts`

**Interfaces:**
- Consumes: `decodeVec`, `encodeVec`, `quantize`, `norm`, `cosine` from `server/reader/cluster.ts`.
- Produces:
  - `type EngageKind = 'open' | 'read' | 'original' | 'save' | 'less' | 'skip'`; `EVENT_WEIGHT: Record<EngageKind, number>` = open 1, read 2, original 2, save 3, less -3, skip -0.3.
  - `interface TastePoint { vec: string; weight: number; count: number; lastAt: number; exampleId: string; exampleTitle: string }`
  - `interface Taste { interests: TastePoint[]; dislikes: TastePoint[]; sites: Record<string, { shown: number; engaged: number }>; positives: number; updatedAt: number }`, `emptyTaste(): Taste`
  - `foldEvent(t: Taste, e: { storyId: string; siteId: string | null; title: string; vec: Int8Array | null; kind: EngageKind }, now: number): Taste`
  - `interface Candidate { id: string; siteId: string; publishedAt: number; vec: Int8Array | null; groupSize: number }`
  - `type Why = { kind: 'sites'; n: number } | { kind: 'interest'; title: string } | { kind: 'explore' } | { kind: 'older' }`
  - `interface Ranked { id: string; score: number; topic: string | null; why: Why | null }`
  - `rankBatch(t: Taste, cands: Candidate[], n: number, now: number): Ranked[]`
- Constants (exported, spec start values): `JOIN_INTEREST = 0.55`, `MAX_INTERESTS = 8`, `MAX_DISLIKES = 4`, `HALF_LIFE_MS = 30 days`, `WEIGHT_FLOOR = 0.2`, `COLD_START_POSITIVES = 15`, `DISLIKE_MIN = 0.5`, `VARIETY_MAX = 0.8`, `EXPLORE_SHARE = 0.15`, `TOPIC_MIN = 0.45`.

- [ ] Tests (assertions):
  - `foldEvent` with a positive kind on an empty taste makes one interest point with weight = the event weight and the example title; a second close vector (cos ≥ 0.55) joins it (count 2); a far one starts a second point.
  - Past 8 interests the two closest merge (length stays 8).
  - `less` and `skip` go to dislikes (weight = abs(weight)); `positives` counts only positive kinds; `sites[siteId].engaged` rises by 1 for positive kinds.
  - `vec: null` updates only site stats.
  - Decay: a point last touched 30 days before `now` has half its weight when scored; one below `WEIGHT_FLOOR` after decay is dropped on the next fold.
  - `rankBatch` cold start (positives < 15): order follows group size, then recency; why `{ kind: 'sites', n }` for groupSize ≥ 3.
  - Warm: a candidate near an interest outranks a far one of the same age; a candidate near a dislike drops below a neutral one; its why is `{ kind: 'interest', title }` and its topic is `i<index>` when cos ≥ `TOPIC_MIN`.
  - Variety: two candidates with cos ≥ 0.8 to each other are not both in a batch while other candidates remain.
  - Exploration: with n = 20 and enough candidates, `floor(20 * 0.15) = 3` slots carry why `explore`.
  - Candidates with `vec: null` are ranked (never dropped); new candidates with no vector get the median interest term, not 0.
  - Returns at most n, no duplicates.
- [ ] Run them: FAIL. Implement. Score formula, verbatim from the spec:
  `score = interest - 0.8 * dislike + 0.15 * log2(groupSize) + 0.10 * sitePrior - 0.1 * ageHours / 12`, where `interest = max(cos(v, p) * min(1, decayedWeight / 5))`, `dislike = max(cos(v, d))` counted only if > 0.5, `sitePrior = smoothed engaged/shown for the site minus the reader's average` (smoothing: `(engaged + 1) / (shown + 10)`). Interest and dislike terms are 0 in cold start.
- [ ] Run: PASS. Commit.

### Task 3: Profile storage and `readerEngage`

**Files:**
- Modify: `shared/reader/schemas.ts`, `shared/collections.ts` (add `readerTaste`, `readerEngageDay`), `shared/reader/requests.ts`, `server/index.ts`
- Create: `server/reader/engage.ts`
- Test: `tests/unit/reader/engage.test.ts` (node:sqlite, as `stories.test.ts`)

**Interfaces:**
- Consumes: Task 2 (`Taste`, `foldEvent`, `emptyTaste`, `EngageKind`).
- Produces:
  - Collection `readerTaste` (`_id = userId`, schema = Taste fields + `userId`), `readerEngageDay` (`_id = ${userId}_${YYYY-MM-DD}`, `{ userId, day, counts: Record<string, number> }`).
  - `EngageEventSchema = { s: string(1..200), k: enum(EngageKind), at: number, b: int 0..1000 optional }` (`b` = batch number; 0 or missing = not ranked).
  - Endpoint `readerEngage: authReq({ input: { events: array(EngageEventSchema).min(1).max(200) }, output: { ok: true }, rateLimit: { max: 60, window: 60 } })`.
  - Endpoint `readerTasteReset: authReq({ input: {}, output: { ok: true }, rateLimit: { max: 10, window: 60 } })`.
  - `readerEngage(db: ReaderDb, sql: SqliteExec, userId: string, events: EngageEvent[], now: number): Promise<{ ok: true }>`; `readerTasteReset(db, userId)`; `loadTaste(db, userId): Promise<Taste>`; `bumpDay(db, userId, now, counts: Record<string, number>)`.
  - Day counter keys: `${kind}_b${min(b, 3)}` (b 0 = unranked or older), and `shown_b${n}` (written by Task 4).
- [ ] Tests: events fold into a stored profile (one interest point after an `open` on a story with a vector); an id with no vector row updates site stats only; an unknown story id is ignored without throwing; day counters add up across two calls; `readerTasteReset` deletes the row; duplicate (s, k) within one call counts once.
- [ ] Implement: load stories' siteId/title and vectors with one SQL each (`_id IN json_each(?)`), fold in event order, one `setDoc` for the profile, one for the day row. Run `npm run db:schema-gen`; fix any `REPLACE_ME`.
- [ ] Run the tests and `no-ai.test.ts`: PASS. Commit.

### Task 4: Ranked batches in `readerStories`

**Files:**
- Modify: `server/reader/stories.ts`, `shared/reader/requests.ts` (input/output), `shared/reader/types.ts` (StoryCard `why`), `tests/unit/reader/stories.test.ts` (helper `subscribe` defaults `rankFeed: false` so existing order tests keep testing newest-first)
- Test: `tests/unit/reader/ranked-stories.test.ts`

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces:
  - Input: `exclude?: string[]` (max 3000), `batch?: number` (1-based, default 1).
  - Output: `ranked: boolean`, `more: boolean` (both always present).
  - `StoryCard.why?: Why` (Task 2's type, exported from `shared/reader/types.ts` and imported by taste.ts).
  - `export const RANK_WINDOW_MS = 48 * 3_600_000`, `export const RANK_CANDIDATES = 2000`.
- [ ] Tests (each with `subscribe(..., { rankFeed: true })` unless stated):
  - Cold start: a story in a 3-site group comes before a newer lone story; its why is `{ kind: 'sites', n: 3 }`; result `ranked: true`, `nextCursor: null`.
  - With a stored taste whose interest matches story A's vector, A comes first and has `topic: 'i0'` and why `interest`.
  - `batchSize: 20` returns at most 20; `more: true` when unread remain.
  - `exclude` with the first batch's ids returns none of them.
  - Fewer than N candidates in 48 h: older unread stories (published 3 days ago) fill the batch newest first, why `older`.
  - Stories with no vector row are listed.
  - `rankFeed: false`, signed out, `read` and `saved`: unchanged results, `ranked: false`.
  - After a ranked call, `readerEngageDay` has `shown_b1` = number returned, and `readerTaste.sites[siteId].shown` rose.
- [ ] Implement inside `readerStories`: when filter `unread`, signed in, prefs `rankFeed !== false`, no `cursor`: candidates = `unreadWhere(...)` + `publishedAt >= now - RANK_WINDOW_MS` + `s._id NOT IN json_each(exclude)`, `LIMIT RANK_CANDIDATES`; vectors by one SQL; group size by `SELECT clusterId, COUNT(*) ... WHERE clusterId IN json_each(?) AND siteId IN json_each(?) GROUP BY clusterId`; `rankBatch`; top-up older with the same where, `publishedAt < now - RANK_WINDOW_MS`, newest first, `LIMIT n - k`; build cards as today (`cardOf`, `groupMembers`), set `topic` from the ranked entry when non-null, else `topicFor`; one profile write and one day row write for `shown`.
- [ ] Run the full `tests/unit/reader` folder: PASS. Commit.

### Task 5: Client engagement events

**Files:**
- Create: `client/reader/engage.ts`
- Modify: `client/reader/api.ts` (`engage`, `tasteReset`), `client/reader/ReaderPager.tsx` (open, read timer, skip, original, less), `client/reader/useStories.ts` (save), `client/reader/ReaderOverlay.tsx` and `client/reader/ReaderView.tsx` (See original handler, "Less like this" button)
- Test: `tests/unit/reader/engage-queue.test.ts`

**Interfaces:**
- Produces: `createEngageQueue({ send: (events) => Promise<void>, every?: (fn, ms) => () => void }): { add(e: EngageEvent): void; flush(): Promise<void>; dispose(): void }` with `ENGAGE_FLUSH_MS = 5000`; `READ_AFTER_MS = 30_000`; a module-level `engage(e)` helper bound to the signed-in user (no-op signed out).
- [ ] Tests: events batch into one send; the same (s, k) is sent once per queue; a failed send keeps the events for the next flush; `dispose` stops the timer.
- [ ] Wire: `open` when the overlay opens a story; `read` once after 30 s with the same story shown; `original` on See original (toolbar and footer link); `save` when toggling to saved; `less` from a "Less like this" footer button in the reader view (also marks the story read and closes the overlay); `skip` in the phone pager where `phoneMarks` marks a story that was never opened and whose card has a `why` other than `older`. `b` = the card's batch number (stored on the card client-side when its batch arrived). Flush on `visibilitychange` to hidden.
- [ ] Run the test, `npm run typecheck`, `npm run lint`: clean. Commit.

### Task 6: Batches, why tags and settings in the client

**Files:**
- Modify: `client/reader/storiesState.ts`, `client/reader/useStories.ts`, `client/reader/readerSession.tsx` (EndPage), phone and computer card rendering (`client/reader/ReaderPager.tsx`, `client/reader/DesktopPages.tsx`), `client/pages/SettingsPage.tsx`
- Test: `tests/unit/reader/stories-batches.test.ts`

**Interfaces:**
- Consumes: Task 4 output (`ranked`, `more`, `why`), Task 1 prefs, Task 3 `readerTasteReset`.
- Produces: `StoriesState.ranked: boolean`, `StoriesState.more: boolean`, `StoriesState.batch: number`; `appendPage` records them; `UseStories.loadNext(): void` (asks for `batch + 1` with `exclude` = every id in the list); `whyText(why: Why): string` in `client/reader/storyCard.ts` = "N of your sites" / `Because you read "<title>"` / "Outside your usual" / "Older".
- [ ] Tests: `appendPage` of a ranked page sets `done: true, more: true`; `loadNext` state goes back to not done and the next page appends after; `whyText` copy for each kind.
- [ ] Implement. EndPage for unread with `ranked && more`: title "That's the best {N}", text "{unreadCount} more unread.", button "Show the next {N}" (`data-id="next-batch"`). Why tag: one muted line above the headline on each card when `showWhy !== false`. Settings, "Reading" section: SwitchRow "Rank for me" (`settings-rank-feed`), a three-button choice "Stories per batch: 20 / 30 / 50" (`settings-batch-20` etc.), SwitchRow "Show why a story is there" (`settings-show-why`), and a text button "Reset what the feed has learned" (`settings-reset-taste`) with a note that opens and saves are recorded even with read tracking off. Changing rank or batch size rebuilds the list (as `announceRegroup` does). A ranked list is rebuilt when the app becomes visible after more than an hour hidden (`REBUILD_AFTER_MS = 3_600_000`).
- [ ] Run unit tests, typecheck, lint. Commit.

### Task 7: Stats script, local end-to-end check, docs

**Files:**
- Create: `scripts/reader/rank-stats.ts` (reads `readerEngageDay` from a SQLite file like `picture-count.ts`; prints per day: shown, open, read, save per batch bucket and open rate)
- Modify: `docs/superpowers/specs/2026-12-20-top-stories-reranker-design.md` (Status: built locally, with any differences)
- [ ] Run the full unit suite (`npx vitest run`), `npm run typecheck`, `npm run lint`: all clean.
- [ ] Start the dev server (background), sign in a test account, follow groups, load the feed: first batch arrives, why tags show, end-of-batch page shows "Show the next 30", the next batch has no repeats, opening a story sends `readerEngage` (network), Settings switches work. Run the e2e smoke spec.
- [ ] Commit. Do not deploy.
