# Grouping the same story from different sites

Status: design, not built. 2026-12-16.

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
3. **Stories are still written once.** The cluster is chosen before the story is saved.

## 1. Grouping method

### Embedding each story

On import, each story's cleaned title plus the first 60 words of its feed text (about
100 tokens) is embedded. The title is cleaned first: the site's own name and boilerplate
are stripped ("… | NPR", "- BBC News", "LIVE:"), so two sites' versions aren't pushed
apart by their branding. Instruction-aware models (Qwen3) get the instruction "Identify
the news event this article reports", which pulls same-event stories together more
than same-topic ones.

Vectors live in a Vectorize index through the framework's d1 + `vector:` collection
support:

```
readerStoryVec { storyId, clusterId, siteId, publishedAt }
  vector: { dimensions: 512, filterable: ['publishedAt'] }
  _id = storyId; pruned after 72 hours
```

512 dimensions: Qwen3, OpenAI v3, Voyage 4 and Gemini all support shortened vectors
(Matryoshka), at almost no loss for this task, and it halves Vectorize cost against 1024.

### Deciding

Query the 10 nearest stories published in the last 48 hours, then group the hits by
cluster. For the best cluster, with `s` the similarity to its nearest member:

| Similarity | Action |
|---|---|
| `s` ≥ high (start 0.85) and ≥ low against the cluster's anchor | join |
| low (start 0.72) ≤ `s` < high | ask the judge |
| `s` < low | new cluster |

The **anchor** is the mean vector of a cluster's first 3 members, then frozen (stored on
`readerCluster`), so a long-running story cannot drift from "Fed decision" to "markets"
to "the election". A story from a site already in the cluster needs the high bar plus
the judge (a site's own follow-up is a different story more often than not).

The **judge** settles the gray band only, expected to be ~10% of stories (~17k pairs a
month; the shadow run measures the real share). To keep it cheap it sees little: both
cleaned titles and each story's first sentence, about 120 tokens a pair, and answers
with one token. Candidates, cheapest first (input/output per 1M tokens as listed in
ugly-bot's catalog or on Workers AI):

| Judge | Kind | $ per 1M in / out | $ per month |
|---|---|---|---|
| none | gray band stays apart | | 0 |
| bge-reranker-base, Workers AI | cross-encoder: scores a pair, no text out | 0.003 / – | 0.01 |
| GLM 5.3 Flash, OpenRouter | small LLM, yes/no | 0.037 / 0.077 | 0.08 |
| Gemma 4 26B, DeepInfra | small LLM, yes/no | 0.08 / 0.35 | 0.17 |
| Claude Haiku 5.5 | small LLM, yes/no | 0.10 / 0.50 | 0.21 |
| gpt-oss-120b, DeepInfra | reasoning model, its thinking tokens bill as output | 0.04 / 0.19 | ~0.40 |

Batch APIs (half price) are ruled out: a group that forms hours late is no use.

Default: **GLM 5.3 Flash**, unless the bake-off shows the reranker is as accurate (it was
trained for search relevance, not "same event", so it may not be), or that the judge
adds too little to keep at all. Haiku 5.5 is run in the bake-off only as the accuracy
reference.

Thresholds are starting values for the tuning step in Rollout.

### Merges

If a story joins one cluster and also clears the high bar for a second one whose anchor
matches the first's, the smaller cluster is merged into the larger: its members'
`clusterId` is rewritten. Rare, and the only time a story row is rewritten. The hourly
cron also compares anchors of clusters started in the last 2 hours, which catches two
sites' versions imported in the same minute before either could see the other.

### What never groups

- Comic sites (`comic` in the catalog) and the satire group.
- Sites marked `"group": false` in `catalog.json` (personal blogs, link logs).
- Template titles: a title within 0.95 similarity of the same site's own posts in the
  last 7 days ("Morning Edition", "Today's deals", "Open thread").
- Stories with under 6 words of title and text after cleaning.

### Storage

```
readerStory    + clusterId (indexed)
readerCluster  { anchor (512 floats), memberCount, firstAt }   _id = first story id
readerStoryVec as above (Vectorize)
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
| Qwen3-Embedding-0.6B | Workers AI | 0.012 | 0.21 | runs inside Cloudflare, next to D1 and Vectorize |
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

Per month, at today's volume, with Qwen3-8B at 512 dims:

| Item | Cost |
|---|---|
| Embeddings, 17.5M tokens | $0.18 |
| Vectorize queries: 175k × 512 dims = 90M queried dims, 50M included | $0.40 |
| Vectorize storage: 72 h ≈ 17k vectors × 512 = 9M dims, 10M included | $0 |
| Judge, GLM 5.3 Flash: ~17k gray-band pairs × ~120 tokens | $0.08 |
| D1: one `clusterId` field and a few `readerCluster` writes | ~$0 |
| **Total** | **~$0.66** |

Ranges: the cheapest embedding with no judge is about $0.45 (nearly all of it Vectorize
queries); Gemini Embedding 2 at 1024 dims with Haiku judging 20% of stories is about $5. The Vectorize included amounts are shared
across the whole Cloudflare account, so other apps' use can push queries into paid usage
(still $0.01 per 1M dims). Cost grows linearly with stories imported (adding sites), not
with readers.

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
- **B (another site, same event) arrives an hour later:** joins A's cluster.
  - A unread: A's card now says "2 sources" on the next refresh. B never shows alone.
    A stays in its place in the list, because the lead is the earliest member and B is
    newer.
  - A already read: B is **folded**, never shown in Unread. It appears in the Read list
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

1. **Shadow mode.** Import embeds, writes `clusterId`, `readerStoryVec` and
   `readerCluster`, and logs each judge call; the list is unchanged. A script, `pnpm run reader:clusters`, prints the last 24 hours of
   groups with 2+ members for review.
2. **Label and bake off.** Label ~300 pairs from two days of real stories (same event /
   not, weighted toward near misses), run the embedding bake-off, pick the model, set
   both thresholds for 95%+ precision, and keep the pairs as test fixtures. The judge's
   own accuracy is measured on the same pairs, for each judge in the table.
3. **Turn on the list projection** behind the setting.
4. **Ship the card and reader UI.**

## Tests

- Unit: title cleaning, the decision table with fake vectors, template-title detection,
  merge rules. No real model calls in unit tests.
- Evaluation script (not CI): precision and recall of the chosen model and judge on the
  labelled pairs, rerun when the model or thresholds change.
- SQL (local SQLite, like the existing stories tests): two users with different sites
  get different leads and counts from one cluster; folding after a read; unfollowing the
  lead's site promotes the next member; signed-out visitors.
- Import: B arriving after A joins A's cluster; the cron merge of two same-minute
  clusters.
