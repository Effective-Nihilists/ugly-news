# Grouping the same story from different sites

Status: built 2026-12-16. Where the build differs from the design below, the build wins:

- **Model:** OpenAI text-embedding-3-small at 512 dims through ugly-app's existing
  `embedGen` (no framework change, no bake-off). Input: cleaned title plus the first 60 words.
- **Thresholds** (tuned on 2,856 real stories from 152 feeds): join at cosine ≥ 0.70 to a
  member and ≥ 0.62 to the group anchor; a match from the same site needs ≥ 0.90. Two groups
  bridged by a story merge only if their anchors are ≥ 0.70 and they share no site.
- **Never grouped:** comics and humor sites, stories under 6 words, near-identical templates.
- **Storage:** int8 vectors in `readerStoryVec`, groups of 2+ in `readerCluster`, both kept
  72 h; the pass compares against a 48 h window in memory. No vector database.
- **Pending:** a story without a `clusterId` is held back from the list for up to 2 h.
- **Setting:** "Group the same story" in Settings (`groupStories`, on by default).

## The problem

Follow NPR, BBC World and the New York Times and the Fed's rate decision shows up three
times. The list already hides a story whose **link** matches one seen earlier (`urlHash`,
`NOT_A_LATER_COPY` in `server/reader/stories.ts`). That only catches the same address. Three
outlets writing about one event use three addresses, so every one shows.

Goal: one entry per event in the feed, with the other sites' versions one tap away.

## AI is allowed for grouping (owner, 2026-12-16)

The reader spec (2026-12-14) said "No AI, embeddings or clustering." The owner lifted that
for grouping on 2026-12-16. AI is used only to **decide which stories belong together**.
It never writes or rewrites text: every headline, snippet and article is still the
publisher's.

## Principles

1. **Precision over recall.** A wrong merge hides a story under someone else's headline.
   A missed merge shows a duplicate, which is today's behaviour. Tune for 95%+ precision.
2. **Groups are global; what a user sees is a projection.** The importer files every
   story into one global group ("cluster") once. Each user's feed shows, per cluster,
   only the members from sites that user follows. No per-user writes, no per-user
   clustering, and no AI cost per user: AI cost scales with stories imported, not readers.
3. **Story rows are written twice.** Import saves the story; the hourly pass sets its
   `clusterId`. Merges are the only other rewrite.

## 1. Grouping method

### Embedding each story

On import, each story's cleaned title plus the first 60 words of its feed text (about
100 tokens) is embedded. The title is cleaned first: the site's own name and boilerplate
are stripped ("… | NPR", "- BBC News", "LIVE:"), so two sites' versions aren't pushed
apart by their branding. Instruction-aware models (Qwen3) get the instruction "Identify
the news event this article reports", which pulls same-event stories together more
than same-topic ones.

Vectors are stored as int8 (512 bytes each) in D1, not in a vector database:

```
readerStoryVec { siteId, publishedAt, clusterId, vec (base64 int8) }
  _id = storyId; index (publishedAt); pruned after 72 hours
```

512 dimensions: Qwen3, OpenAI v3, Voyage 4 and Gemini all support shortened vectors
(Matryoshka), at almost no loss for this task. int8 keeps cosine order within rounding.

### The clustering pass: brute force, in memory, no vector search

Feeds are checked at most hourly: the `readerHourly` cron (7 past the hour) starts a
chain of `readerFeedBatch` jobs, 10 sites each, over every due site (busy sites hourly,
quieter ones every 3 or 6 hours). New stories therefore arrive in one burst an hour.

Grouping does not run per story at import, and not per reader request. It runs as **one
pass an hour**, queued by the last job of the feed chain, over every story imported since
the last pass:

1. Embed the new stories (one batched call).
2. Load the last 48 hours of vectors: ~12k rows, ~8 MB.
3. Compare each new story with all of them, and with each other, in memory: ~240 new
   stories × 12k × 512 ≈ 1.5G multiply-adds, a few seconds of Worker CPU.
4. Write `clusterId` for every new story (its own id, or the group it joined), and
   update `readerCluster`.

Import saves a story with `clusterId` null, and the list leaves those out, so a story
first appears already grouped: B never shows as its own card before joining A. That adds
the length of the feed chain (minutes) to a wait that is already up to an hour. If a pass
fails, stories still null after 2 hours are listed ungrouped, so nothing is lost.

A vector database is not needed: the window is small (48 hours) and the pass sees all new
stories at once, so a full scan is cheaper and simpler than an index, and same-minute
stories from two sites meet each other in the same pass.

**Why not group per reader request** (load the reader's latest ~10k stories and group
them before returning)? Every page of every reader would redo the same comparisons on the
same stories, and the result would not be stable:

- The list pages 40 at a time with a cursor. Grouping per request means grouping the
  whole window again for every page, or pages disagree on which story leads which group.
- The unread window is 30 days, not 48 hours, so a heavy reader's backlog is larger than
  10k, and the cut changes which groups form.
- "Read one version, the others fold" needs the same groups tomorrow as today. Groups
  recomputed from a different input set (a site followed, a story expired) can split or
  regroup, so a read story stops hiding its sibling.
- Per request it is ~8 MB of D1 reads and seconds of CPU on the hot path, against once
  once an hour for everyone.

The groups are still per user: the clustering is global, and what each user sees is the
projection onto the sites they follow (section 2). Only the similarity work is shared.

### Deciding

For each new story, find its most similar story in the window. With `s` that similarity:

- `s` ≥ threshold (start 0.85) and ≥ 0.75 against that story's cluster **anchor**: join.
- otherwise: the story stays its own group.

No borderline check for now (owner, 2026-12-16): near misses stay apart, which shows a
duplicate rather than hiding a story. The shadow run measures how many near misses there
are; if they matter, a cheap judge can be added later (bge-reranker-base on Workers AI at
~$0.01 a month, or GLM 5.3 Flash at ~$0.08, both for ~17k pairs at ~120 tokens).

The **anchor** is the mean vector of a cluster's first 3 members, then frozen (stored on
`readerCluster`), so a long-running story cannot drift from "Fed decision" to "markets"
to "the election". A story from a site already in the cluster needs 0.92 (a site's own
follow-up is a different story more often than not).

Thresholds are starting values for the tuning step in Rollout.

### Merges

If a new story clears the bar for two clusters whose anchors also match each other, the
smaller cluster is merged into the larger: its members' `clusterId` is rewritten. Rare.

### What never groups

- Comic sites (`comic` in the catalog) and the satire group.
- Sites marked `"group": false` in `catalog.json` (personal blogs, link logs).
- Template titles: a title within 0.95 similarity of the same site's own posts in the
  last 7 days ("Morning Edition", "Today's deals", "Open thread").
- Stories with under 6 words of title and text after cleaning.

### Storage

```
readerStory    + clusterId (indexed). Null at import; the hourly pass sets it.
readerCluster  { anchor (512 int8), memberCount, firstAt }   _id = first story id
readerStoryVec as above
```

Existing stories are backfilled with `clusterId = _id` (30-day retention, so this retires
itself), then the last 48 hours are embedded and clustered once.

### Choosing the embedding model

Cost is not the deciding factor: at ~5,800 stories a day (~175k a month, ~17.5M tokens)
every option costs under $4 a month. Prices as of December 2026, from provider pages and
price trackers; the starred ones came from a single aggregator and need checking.

| Model | Provider | $ per 1M tokens | $ per month | Notes |
|---|---|---|---|---|
| EmbeddingGemma 2* | Workers AI | 0.0017 | 0.03 | launched 2026-11-12, unverified |
| Qwen3-Embedding-8B | DeepInfra | 0.01 | 0.18 | strong on MTEB, instruction-aware; ugly-bot already uses DeepInfra |
| Qwen3-Embedding-0.6B | Workers AI | 0.012 | 0.21 | runs inside Cloudflare, next to D1 |
| bge-m3 | Workers AI | 0.012 | 0.21 | older; fixed 1024 dims |
| text-embedding-3-small | OpenAI | 0.02 | 0.35 | **what ugly-app's `embedGen` uses today** |
| voyage-4-lite* | Voyage | 0.02 | 0.35 | |
| jina-embeddings-v3* | Jina | 0.02 | 0.35 | |
| voyage-4* | Voyage | 0.06 | 1.05 | |
| mistral-embed* | Mistral | 0.10 | 1.75 | |
| text-embedding-3-large | OpenAI | 0.13 | 2.28 | |
| Gemini Embedding 2* | Google | ~0.18–0.20 | ~3.30 | |
| Cohere Embed v4 | Cohere | not found | | |

Pick by a **bake-off**: embed the same two days of real stories (~12k stories, ~1.2M
tokens) with five candidates (Qwen3-8B, Qwen3-0.6B on Workers AI, EmbeddingGemma 2,
text-embedding-3-small, voyage-4-lite) and score each against the labelled pairs from
Rollout step 2. Whole bake-off: under $1.

Likely winner on value: **Qwen3-Embedding-8B on DeepInfra**, with **Qwen3-0.6B on Workers
AI** as the choice if a call that never leaves Cloudflare matters more than a few points
of accuracy.

Any model other than text-embedding-3-small needs a framework change: a new provider in
ugly-bot's `embedGen` route (`server/proxy/embed-gen.ts`) and a model option in
ugly-app's embedding client, published as new versions (never a patch in ugly-news).

### Total running cost

Per month, at today's volume, with Qwen3-8B at 512 dims and no borderline check:

| Item | Cost |
|---|---|
| Embeddings, 17.5M tokens | $0.18 |
| D1 reads: 24 passes a day × ~12k vector rows ≈ 9M rows | ~$0.01 |
| D1 writes: ~5,800 vector rows and ~5,800 clusterId writes a day | ~$0.35 |
| Vector database | none |
| **Total** | **~$0.55** |

D1's Workers Paid allowance (25 billion rows read, 50 million written a month, shared
by the account) likely covers the D1 lines, so the real bill is about the embeddings.
The most expensive embedding model (Gemini Embedding 2) brings the total to ~$3.70. Cost
grows linearly with stories imported (adding sites), not with readers.

## 2. How grouping varies per user, and as stories arrive

### The projection

`stories.ts` already answers "hide this story when a story with the same link, on a site
this user follows, was seen first." Grouping adds the same clause for `clusterId`:

- **Lead:** a story is listed only if no other story in its cluster, on the user's sites
  and inside their window (`siteSince`, 30 days), was first seen earlier (ties: smaller
  id). So the card is always the earliest version the user can see.
- **Unread:** a cluster leaves Unread as soon as **any** visible member is read.
- **Members:** a second query fetches the page's other members
  (`clusterId IN (page) AND siteId IN (user's sites)`) and attaches them to each card as
  `others: { id, siteName, title, publishedAt, image }[]`.

Since the unread count counts leads, it counts events, not stories.

### Different follows, different groups

The cluster {NPR, BBC, Reuters, Verge} looks like this to three users:

| Follows | Sees |
|---|---|
| NPR, BBC, Reuters | one card, NPR leads, "3 sources" |
| Reuters, Verge | one card, Reuters leads, "2 sources" |
| Verge only | a plain Verge card, no group |

Stop following NPR and the next earliest version (BBC) becomes the lead with no rewrite.
A subset of a coherent cluster is coherent, which is why clustering globally and
filtering per user works: no user can see two unrelated stories glued together by a
third site they don't follow.

### As stories arrive

- **A arrives:** its own cluster; every follower sees a plain card.
- **B (another site, same event) arrives an hour later:** joins A's cluster in that
  hour's pass, before it is listed.
  - A unread: A's card now says "2 sources" on the next refresh.
    A stays in its place in the list, because the lead is the earliest member and B is
    newer.
  - A already read: B is **folded**, gone from Unread after the pass. It appears in the Read list
    inside A's group. The point is not to see the event twice.
  - The user doesn't follow A's site: B is the lead and shows normally.
- **A late story with real news** ("death toll rises to 40") usually differs enough in
  words to start a new cluster; when it doesn't, it folds. Acceptable at this precision
  target; an option would be to resurface a read group once it gains 3+ new sources.
- **Clusters close after 48 hours.** Day three of a story is a new group.

Marking read, unread and "Mark all read" keep working per story id. "Mark read" on a
group card marks every visible member, so reading it on another device agrees.

A setting, "Group the same story from different sites" (on by default, `groupStories`
in `readerPrefs`), turns the clauses off.

## 3. The UI

### Card in the list

- Headline, snippet and picture come from the lead. When the lead has no picture, the
  card borrows the first member's.
- Byline: **NPR** · 3 hours ago · **+2 sources**.
- Desktop `big` and `wide` cells, which have room, list up to two others under the
  snippet, one line each, tappable:
  > BBC · Fed holds rates, signals two cuts next year
  > Reuters · Powell: no rush to cut as inflation lingers
- Phone cards and the small desktop cells (`side`, `col`) show the "+2 sources" pill
  only. A group takes one slot in a page, the same as a story.

### Reader view

- Under the headline, a row of source chips: **NPR** · BBC · Reuters. The current one is
  filled. Tapping a chip swaps the article in place and marks that version read. On a
  phone the row scrolls sideways and must not start a page swipe.
- After the article, "Other coverage": each other version with site, headline, age and
  the first line of its text. That is the natural next step after finishing one version.
- Save saves the version that is open. The Saved list stays ungrouped (saves are
  explicit).

### Read list

One entry per group with the version(s) read listed; a folded version shows there under
its group.

## Rollout

1. **Shadow mode.** The pass embeds, writes `clusterId`, `readerStoryVec` and
   `readerCluster`, and logs near misses (similarity just under the threshold); the list
   is unchanged. A script, `pnpm run reader:clusters`, prints the last 24 hours of
   groups with 2+ members for review.
2. **Label and bake off.** Label ~300 pairs from two days of real stories (same event /
   not, weighted toward near misses), run the embedding bake-off, pick the model, set
   both thresholds for 95%+ precision, and keep the pairs as test fixtures.
3. **Turn on the list projection** behind the setting.
4. **Ship the card and reader UI.**

## Tests

- Unit: title cleaning, the decision table with fake vectors, template-title detection,
  merge rules. No real model calls in unit tests.
- Evaluation script (not CI): precision and recall of the chosen model on the
  labelled pairs, rerun when the model or thresholds change.
- SQL (local SQLite, like the existing stories tests): two users with different sites
  get different leads and counts from one cluster; folding after a read; unfollowing the
  lead's site promotes the next member; signed-out visitors.
- Import: B arriving after A joins A's cluster; the cron merge of two same-minute
  clusters.
