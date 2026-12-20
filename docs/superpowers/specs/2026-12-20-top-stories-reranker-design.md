# Top stories: a personal re-ranker

Status: built locally 2026-12-20 (plan: docs/superpowers/plans/2026-12-20-top-stories-reranker.md), not deployed. Where the build differs from the design below, the build wins:

- "Less like this" is a button in the reader view's footer (there is no story menu on cards); it marks the story read and closes the view.
- `skip` is recorded per page passed on a phone, not per story on-screen time.
- Exploration slots apply only once the taste is warm (15+ positive events).
- Engagement events are folded on each `readerEngage` call; there is no `readerEngageBatch` table.
- Measuring: `pnpm exec tsx scripts/reader/rank-stats.ts` over a D1 export.

## Why

The owner follows enough sites to get 500+ new stories a day (the per-feed cap of 25 a
day only trims the busiest feeds). That is far more than anyone reads, so the list
stops being a newspaper and becomes a backlog. The owner wants the app to pick what is
worth reading first, while every story stays the publisher's own headline, picture and
article.

## Decided by the owner (2026-12-20)

- **AI may curate.** It decides what is shown and in what order. It never writes text:
  no summaries, no rewritten headlines, no generated pictures. Opening a story always
  shows the real article.
- **The approach:** a re-ranker that scores each story by how close its text embedding is
  to the stories the reader engaged with.
- **Page grouping by topic stays**, adapted to a ranked list (see "Pages").
- **Top is the only feed.** It replaces today's Unread list; there is no separate "All"
  tab. Read and Saved stay as they are.
- **Top follows the group filter**, exactly as Unread does today (`groupIds`).
- **The count is per refresh, not per day.** Each build gives the best N of what is
  left unread; refreshing or asking for more gives the next best N.
- **Labelling** (news vs deal post, gift guide, sponsored, etc.) is a separate, later
  piece. Not in this design.

This lifts the 2026-12-14 spec's non-goal "personalised ranking". It needs **no new AI
calls**: it reuses the vectors the grouping pass already makes (`readerStoryVec`), so AI
cost does not change and `tests/unit/reader/no-ai.test.ts` still holds as written.

## Goals

1. The feed shows the best stories first, in batches of N (setting: 20, 30 or 50). Each
   batch ends in "That's the best 30. 471 more unread. [Show the next 30]".
2. It learns from what the reader opens, reads, saves and skips, with no setup.
3. Every unread story stays reachable by asking for more batches (see 4, "Past the
   ranked window"). Nothing is hidden for good.
4. The reader can see why a story is there and can say "less like this".
5. "Rank for me" off in Settings gives today's newest-first list, unchanged.

## Non-goals

- Labels and filler filtering (later).
- Learning across users ("people like you read..."). Each reader's taste is their own.
- Any AI call per user or per request.
- Ageing old unread stories out of the feed (a separate idea).
- A daily limit. The owner chose per refresh (2026-12-20).

## Anti-goals (a failure even if it works)

- A story the reader would have wanted can never be reached. Every unread story must
  come up within some number of "next" batches.
- Stories marked read that were never on screen (the 2026-12-14 rule still holds; the
  ranked feed marks exactly as the list does today).
- The list reorders under the reader while they read it.
- The feed gets narrower every week until it shows one subject (a filter bubble).
- Opening the feed is slower than opening Unread today.

## Approaches considered

| | How | Trade-off |
|---|---|---|
| **A. Interest centroids (picked)** | Keep up to 8 "interest" points and 4 "not for me" points per reader in embedding space, updated as they engage. Score = closeness to the nearest interest, minus closeness to a dislike, plus simple priors. | Cheap, explainable ("because you read X"), works with few examples, handles a reader with several unrelated interests. Rougher than a trained model. |
| B. Per-reader trained model | Logistic regression over the 512-d vector plus features, retrained nightly on the reader's history. | Learns weights properly, but needs hundreds of labelled examples, keeping vectors past 72 h for retraining, and is hard to explain. A good phase 2 if A plateaus. |
| C. LLM judges each story | Ask a model "would this reader want this?" per story. | Cost scales with readers × stories, slower, opaque, and an AI call per user. Rejected. |

A was picked because it matches the owner's framing (embedding closeness to engaged
stories), needs no new AI, and can explain itself. Its data (engagement events) is
exactly what B would need later, so nothing is wasted if we move to B.

## 1. Engagement signals (new)

Today a "read" mark means only that the reader moved past the story, so it says nothing
about interest. The client records what the reader actually did and sends it the way
marks are sent: one row per call, however many events it carries.

```
readerEngageBatch { userId, at, events: [{ s: storyId, k: kind, ms?, at }] }
  indexed by userId; folded into the taste profile, then deleted (see 2)
```

| Kind | When | Weight (start values, tunable) |
|---|---|---|
| `save` | Saved | +3 |
| `original` | Tapped See original | +2 |
| `read` | Reader view open for 30 s or more, or scrolled past half the text | +2 |
| `open` | Opened the reader view | +1 |
| `less` | Tapped "Less like this" (new, see 6) | -3, into dislikes |
| `skip` | Phone: the story's page was on screen and the reader moved on without opening it | -0.3 |

Rules:
- `open`, `read`, `original`, `save` and `less` count wherever they happen (the feed,
  Read, Saved, a story's other coverage). `skip` counts only on ranked batches, never on
  the newest-first fallback or with ranking off, so scrolling through volume cannot build
  dislikes out of plain quantity (builder check, 2026-12-20).
- `open` and `read` stack (an opened, read story counts +3). A story counts once per kind.
- Prefetching a story (`usePrepareAhead`) is **not** an open. Only the overlay opening is.
- On a computer, moving past a page is a weaker signal (the whole page marks read at
  once), so `skip` is phone-only in v1.
- With "Mark as read" off (`trackRead: false`) or "Rank for me" off, events are still
  recorded: they are about taste, not read state. Settings says so next to the reset
  button.
- Vectors expire 72 h after the story's `publishedAt` (`VEC_TTL_MS`,
  `server/reader/clusterPass.ts`), not after the event. So events are folded **on each
  `readerEngage` call**, not by the hourly pass, and an event on a story older than that
  updates only the site stats.

## 2. The taste profile

```
readerTaste { _id = userId, interests: Point[], dislikes: Point[],
              sites: { [siteId]: { shown, engaged } }, positives, updatedAt }
Point { vec (base64 int8, 512), weight, count, lastAt, exampleStoryId, exampleTitle }
```

- **Folding events in.** When a `readerEngage` call arrives, the server loads those
  stories' vectors from `readerStoryVec` (still there: events arrive within hours, vectors
  live 72 h), then for each positive event: find the nearest interest point. If cosine
  >= 0.55 (tunable), move it toward the story (running mean weighted by the event weight)
  and add the weight; otherwise start a new point. Past 8 points, merge the two closest.
  Negative events do the same into `dislikes` (max 4). A story with no vector (comics,
  humour, very short items are not embedded for grouping) updates only the site stats.
- **Forgetting.** Weights halve every 30 days (applied on read, from `lastAt`), so tastes
  can change. A point whose weight falls below a floor is dropped.
- **Site stats** count stories shown in a ranked batch and engaged, for the site prior.
- **Example story.** Each point keeps the title of its strongest example, for "why" tags
  (real headline text, nothing generated).
- One row per reader, rewritten on each engage call (one D1 write per call, like marks).
- **Reset** in Settings deletes the row.

## 3. Scoring

For each unread story in the window:

```
score = 1.0 * best interest  (max over points of cos(v, p) * min(1, p.weight / 5))
      - 0.8 * worst dislike  (max over dislike points of cos(v, d), if above 0.5)
      + 0.15 * log2(group size on the reader's sites)
      + 0.10 * site prior    (smoothed engaged/shown for the site, centred on the reader's average)
      - recency              (0.1 per 12 h of age)
```

All coefficients are starting values for the builder to tune on the owner's real data.

- **Cold start.** Until the profile has 15 positive events, the interest and dislike
  terms are off and the feed ranks by group size, site prior and recency. It is useful on day
  one (big multi-site stories first) and gets personal as the reader uses it.
- **No vector.** A story without a vector scores on group size, site prior and recency
  only. Comics therefore compete on how much the reader opens that comic site.
- **Too new for a vector.** Stories under about an hour old have no vector or group yet
  (the grouping pass is hourly; today they are held back up to 2 h anyway). Any that do
  reach the list get a neutral interest term (the reader's median), not zero, so they
  are not buried for being new.

## 4. Building the feed

- `readerStories` with filter `unread` and ranking on: the server loads the reader's
  unread stories of the **last 48 hours** with today's rules (the request's `groupIds`,
  siteSince, grouping, read marks), up to 2,000 rows, joins their vectors, scores them,
  and returns the best N (the setting) in one response, already ordered, plus the unread
  count. No cursor paging inside a batch.
- **Next batch.** "Show the next 30" asks again, passing the ids already shown in this
  session so they are excluded even before their read marks land. The client keeps the
  batches it has, in order, and appends the new one.
- **Past the ranked window.** When fewer than N ranked stories are left, the batch is
  topped up with older unread stories (older than 48 h, so mostly without vectors),
  newest first, using today's cursor query. Those carry the why tag "Older". So every
  unread story is reachable.
- **Variety.** Picking greedily by score, a story whose cosine to an already picked story
  is >= 0.8 is set aside unless nothing else is left (one event, or one narrow topic,
  cannot fill the list; its other coverage is still under the story's source chips).
- **Exploration.** 15% of the slots (5 of 30) go to stories the profile would not pick:
  half to the biggest groups not yet chosen, half to the best story from sites (within
  the filter) the reader rarely sees in ranked batches. Their why tag says "Outside your
  usual".
- **Snapshot.** Each batch is fixed when it is built and kept on the client (as pages are
  pinned today). The whole list is rebuilt from scratch on pull-to-refresh, on changing
  the group filter, and on returning to the app after an hour. Events change the
  profile, never a batch already on screen.
- **Cost check.** 2,000 rows x (8 + 4) points x 512 dims is about 12M multiply-adds, a few
  ms of Worker CPU. The D1 reads (about 2,000 story rows plus 2,000 vector rows) are the
  real cost, about the same as two pages of today's list; the builder should measure
  them against the D1 budget and lower the window or cap if needed.

## 5. Pages

The page builder (`shared/reader/layout.ts`) is reused on the ranked list. A story's
topic, which today is its group or else its site, becomes its group or else **the
interest point it matched** (`topic: "i3"`), so a page gathers stories on one interest
from several sites rather than one site's stories. Since a batch only holds the best N, a page
can only pull in stories that earned a place: no low-scoring story rides along with a
high one. A page never spans two batches. In cold start (no interest points) the topic falls back to the site, as today.

## 6. What the reader sees

```
 Unread  (group filter as today)                  <- same screen, now ranked
 ---------------------------------------------
 4 of your sites                                  <- why tag, small, muted
 Fed holds rates, signals two cuts in 2027
 ...
 Because you read "Rivian's new R2 ships..."      <- interest match
 ...
 Outside your usual                               <- exploration slot
 ---------------------------------------------
 That's the best 30. 471 more unread.            <- end of a batch
                     [Show the next 30]
```

- **Why tag** per story: the strongest of "N of your sites" (group size >= 3), "Because
  you read <example title>", "Outside your usual", or "Older". Setting to hide tags.
- **Less like this**: in the story's menu (and the reader view's menu). Records `less`
  and hides the story from the current batch.
- **Settings:** Batch size (20 / 30 / 50), Show why tags, Reset what the feed has
  learned, and "Rank for me" (off: today's newest-first list, unchanged).
- Read, Saved and the menus are unchanged.

## 7. Measuring it

Log per reader per day (no AI, plain counters): stories shown, opened, read and saved,
split by batch number (first, second, third and later) and by ranked vs "Older". With
ranking working, the first batch's open rate should be clearly higher than later ones.
Success after two weeks of owner use: the first batch's open rate at least twice that of
batches 3 and later, and the owner rarely needs more than two batches. Baseline: the
same counters for a few days with ranking off. A small CLI script prints the trend.

## Constraints

- Cloudflare Workers + D1; the existing hourly grouping pass and `readerStoryVec` (72 h).
- D1 bills rows read and written and has been overloaded by bursts: engagement is
  batched (one row per call), the profile is one row per reader.
- `tests/unit/reader/no-ai.test.ts` must keep passing: no new AI imports.
- Phone first (most use is on a phone): signals and UI are designed for swiping.

## Deploying

Build and verify locally; deploying needs the owner's go-ahead.

## Left to the builder

- Exact thresholds and weights (start values above), tuned on the owner's data.
- How the client detects `read` (time vs scroll) and `skip` (page on screen time).
- Whether the engagement batches are folded on each call or by the hourly pass, as long
  as vectors are still alive when folded.
- The empty and loading states of the feed, and the copy of the end-of-batch card.
- The measuring script's form.
