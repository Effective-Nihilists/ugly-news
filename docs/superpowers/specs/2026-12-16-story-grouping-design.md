# Grouping the same story from different sites

Status: design, not built. 2026-12-16.

## The problem

Follow NPR, BBC World and the New York Times and the Fed's rate decision shows up three
times. The list already hides a story whose **link** matches one seen earlier (`urlHash`,
`NOT_A_LATER_COPY` in `server/reader/stories.ts`). That only catches the same address. Three
outlets writing about one event use three addresses, so every one shows.

Goal: one entry per event in the feed, with the other sites' versions one tap away.

## Decision needed from the owner

The reader spec (2026-12-14) says "No AI, embeddings or clustering." This design adds
**clustering, without AI or embeddings**: word statistics over the title and the first
lines of the feed text, computed on import. It costs no AI money and a few D1 row writes
per story. Recall is lower than embeddings would give: stories about one event with
headlines that share almost no words ("Fed holds rates steady" vs "Powell signals
patience") stay apart. Embeddings (Workers AI, a fraction of a cent per thousand stories)
could be added later as a second signal on the same structure.

## Principles

1. **Precision over recall.** A wrong merge hides a story under someone else's headline.
   A missed merge shows a duplicate, which is today's behaviour. Tune for 95%+ precision.
2. **Groups are global; what a user sees is a projection.** The importer files every
   story into one global group ("cluster") once. Each user's feed shows, per cluster,
   only the members from sites that user follows. No per-user writes, no per-user
   clustering.
3. **Stories are still written once.** The cluster is chosen before the story is saved.

## 1. Grouping method

### Text features

For each new story, from the title (weight 2) and the first 60 words of the feed text
(weight 1):

- Strip the site's own name and boilerplate from the title ("… | NPR", "- BBC News",
  "Opinion:", "LIVE:").
- Lowercase, drop punctuation and a fixed English stopword list, fold plurals.
- Keep numbers ("4.25%", "737") and note which words were capitalised mid-sentence
  (names: "Powell", "Kherson"). Names and numbers count 1.5x.

### Candidates: an inverted index of terms

New collection `readerTerm`, one row per (term, story), for the story's ~15
highest-weighted terms:

```
readerTerm: { term, storyId, clusterId, siteId, publishedAt }
index: (term, publishedAt)
```

On import, one query fetches every row sharing a term with the new story from the last
48 hours. The same result gives each term's **document frequency** (rows per term), which
drives the weights (IDF): a term in 300 stories today ("Trump") counts little, one in 4
stories ("Kherson") counts a lot. Terms in more than 200 stories are ignored outright, so
the stopword list adapts to the news. Rows are pruned after 72 hours.

At ~5,800 stories a day that is ~90k small rows a day, well under a dollar a month of D1
writes.

### Scoring

The candidates are grouped by cluster. A cluster keeps a **centroid**: the summed term
weights of its first 5 members, then frozen, so a long-running story cannot drift from
"Fed decision" to "markets" to "Trump".

The new story joins the best cluster when all of these hold:

- cosine similarity with the centroid ≥ 0.45 (starting value, tuned in shadow mode);
- it shares at least 2 rare terms (document frequency ≤ 20) with the cluster, one of
  them in its title;
- the cluster's first member is less than 48 hours older than the story.

A story from a site that already has a member in the cluster needs ≥ 0.7 (a site's own
follow-up is a different story more often than not).

Otherwise the story starts a new cluster, whose id is the story's own id. Every story
gets a `clusterId`, so singletons need no special case.

### Merges

If a story clears the bar for two clusters and their centroids also clear it against each
other, the smaller cluster is merged into the larger: its members' `clusterId` is
rewritten. This is rare and is the only time a story row is rewritten. The hourly cron
also compares clusters started in the last 2 hours with each other, which catches two
sites' versions imported in the same minute before either could see the other.

### What never groups

- Comic sites (`comic` in the catalog) and the satire group.
- Sites marked `"group": false` in `catalog.json` (personal blogs, link logs).
- Template titles: a title within 0.8 of the same site's own posts in the last 7 days
  ("Morning Edition", "Today's deals", "Open thread").
- Titles left with fewer than 3 terms after cleaning.

### Storage

```
readerStory   + clusterId (indexed)
readerCluster { centroid (top 30 terms), memberCount, firstAt }   _id = first story id
readerTerm    as above
```

Existing stories are backfilled with `clusterId = _id` (30-day retention, so this
retires itself), then the last 48 hours are run through the clusterer once.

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

1. **Shadow mode.** Import writes `clusterId`, `readerTerm` and `readerCluster`; the
   list is unchanged. A script, `pnpm run reader:clusters`, prints the last 24 hours of
   groups with 2+ members for review.
2. **Tune.** Label ~300 pairs from two days of real stories (same event / not), set
   the thresholds for 95%+ precision, and keep those pairs as test fixtures.
3. **Turn on the list projection** behind the setting.
4. **Ship the card and reader UI.**

## Tests

- Unit: title cleaning, term weights, scoring on the labelled pairs (positives and
  near-miss negatives), template-title detection.
- SQL (local SQLite, like the existing stories tests): two users with different sites
  get different leads and counts from one cluster; folding after a read; unfollowing the
  lead's site promotes the next member; signed-out visitors.
- Import: B arriving after A joins A's cluster; the cron merge of two same-minute
  clusters.
