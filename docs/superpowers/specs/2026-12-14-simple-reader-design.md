# Ugly News as a simple reader: design

Status: built and verified locally on 2026-12-14; deployed to https://news.ugly.bot on 2026-12-15 (owner go-ahead). The design was approved
by the owner on 2026-12-14, with the daily limit and image handling settled the same day.
Deploying is not approved. Items marked **(call)** are the writer's decisions, not
something the owner asked for. The reader view survey is in
[2026-12-14-reader-survey.md](2026-12-14-reader-survey.md); `reader:check-feeds` and the
survey must run again from Cloudflare, but only after the owner approves a deploy.

## Intent

The owner opens Feedly and Flipboard every day, in short bursts, to keep up with
news and culture. They want one simple app for that: real posts from many sites,
marked read as they scroll.

It works if the owner can open it on a phone, clear a few minutes of stories,
close it, and later see only what is new.

## What the owner asked for

- Coverage as broad as Feedly and Flipboard. It must include Boing Boing,
  Politico, Uncrate, The Daily WTF, Cool Material and xkcd, plus similar sites.
- Sites come in groups. A user subscribes to groups, then turns specific sites
  in those groups on or off.
- The real content. No AI rewrites.
- Stories are easily marked read by scrolling or swiping past them.
- Tapping a story opens reader view by default, with an option to see the original.
- Left/right comparison is at most optional. It is not in this version.

## Non-goals

Podcast, satire, AI summaries, AI ad filter, left/right comparison, story
clustering, daily email, personalised ranking, comments, search, native apps and
the fact-checker extension **(call: email, search and the extension)**.

## What would make it a failure

- A subscribed site silently shows nothing.
- Stories get marked read that the user never had on screen.
- Reading takes more taps, or is slower, than Feedly.
- Each story costs AI money.

## Approaches considered

- **A. Feed first.** Feed content in the list; a tap opens the site. Cheapest, but
  snippet-only sites always mean leaving the app.
- **B. Feed first plus reader view. Chosen by the owner**, with reader view as the
  default and the original as an option.
- **C. Headlines that open the sites.** Best looking, but slow for short bursts and
  wastes feeds that carry the full post.

It is built inside the ugly-news repo, reusing feed fetching, accounts and the
page shell **(call)**.

## Constraints found on 2026-12-14

- Production was shut down on 2026-10-25. `.uglyapp` has a `retired` key and the
  deploy scripts exit 1. **Deploying, or removing those guards, needs the owner's
  explicit go-ahead. Approval of this design is not that.** Build and verify locally.
- The importer skips items with no text. That drops every Cool Material and xkcd
  item, and most Cyanide & Happiness and Work Chronicles items.
- The importer does not read RSS 1.0 (`rdf:RDF`), so Deutsche Welle and Slashdot
  import nothing.
- The language filter wrongly drops some short English posts (3 of 30 from Politico).
- Article pages for Boing Boing, Politico, Axios and NYT answered 403 to our
  fetcher. Cool Material, Kotaku, BBC, The Verge and The Dispatch answered 200. These
  tests ran from a Mac; Cloudflare's addresses may be blocked by more sites.
- Uncrate's working feed is `https://feeds.feedburner.com/uncrate`. Its items have
  no `<link>`; the story address is in `<guid>`, so the importer needs that fallback.
- Politico's working feeds are on `rss.politico.com`.
- D1 bills rows written and has been overloaded by bursts here before. Keep
  `withD1Retry` and the bounded retention batches.
- The scheduled-job comments in `shared/cron.ts` explain why a new cron string may
  not fire. Reuse the existing hourly one.

## How it behaves

### Groups and sites

- A site can be in more than one group. Groups and built-in sites live in one file
  in the repo.
- Subscribing to a group turns on all its sites. The user can then turn any off. A
  site can also be turned on without its group; its stories then appear under All.
- A site's on/off choice belongs to the site, not to the group: off means off
  everywhere, until the user turns it on again, even if they resubscribe to the group
  **(call)**.
- When a site is later added to a group, subscribers get it automatically unless
  they turned it off **(call)**.
- Unsubscribing from a group hides its sites, except any the user turned on
  individually or that another subscribed group contains.
- Users can add a site by pasting its address. The app finds its feed, shows the
  latest few posts as a check, and adds it to that user's "My sites" group. If there
  is no feed, say so plainly **(call: adding by address was proposed, not requested)**.
- First sign-in opens the group picker with nothing preselected. Signed-out
  visitors can browse built-in groups; subscribing, saving and read marks need
  sign-in **(call)**.

### Phone

- The app opens on a landing page: the number of stories waiting, Unread / Read / Saved,
  and the user's groups as filters. Several groups can be on at once.
- Swiping from the landing page, in either direction, opens the first story. From there
  each story fills the screen: finger left for the next one, finger right for the
  previous one. Swiping back from the first story returns to the landing page.
- The story page is the reader view. Scrolling down inside it reads the full text.
- The layout suits the story ("Mixed"): comics show whole, visual stories lead with a
  large picture, news leads with the headline.
- A subtle menu button sits at the top left. It opens the landing page as a popup over the
  story. Changing a filter there moves to the first matching story. It also links to the
  group picker. A save button sits at the top right.

### Computer

- The same landing page comes first. Below it, stories come in full-height pages, and the
  scroll wheel turns exactly one page per notch or trackpad flick. Arrow keys, Page Up,
  Page Down and Space do the same.
- Each page is a Mixed spread of up to four stories. A comic always shows whole.
- Clicking a story opens reader view over the page, with Previous, Next, See original,
  Save and Close.
- The same menu button opens the same popup.

### Order and content

- Newest first, with no ranking.
- If an item has no text, show its title and picture. Never drop it for that reason.
- The same article address from two feeds appears once.

### Marking read

- Phone: moving forward past a story marks it read. Computer: moving forward past a page
  marks every story on it read, and opening a story marks that one.
- Moving back, changing filters and loading never mark anything.
- Nothing disappears while reading; read stories leave Unread the next time the list is
  built. They stay available under Read for 30 days.
- A story can be marked unread from its page, and a whole computer page can be kept unread.
- Marks sync between devices and survive closing the app immediately after a swipe. Two
  devices marking at once must merge, not overwrite.

### Reader view

- Title, site, author, date, text, pictures and links as published, with no rewriting.
- If the feed carries the full post, show it. Otherwise show the feed text at once, fetch
  the page the first time someone opens it, and swap in the full article. On the phone,
  fetch the next story ahead of the swipe.
- If the page is blocked or cannot be cleaned up, keep the feed content and say "This site
  only shares a preview."
- "See original" is on every story and opens the publisher's page in a new tab.
- Saved stories do not expire **(call)**.
- Full text fetched from a site's page is shown only to signed-in users, and story pages
  are not offered to search engines **(call: this is other people's writing)**.

## The parts

1. **Catalog:** groups and built-in sites, replacing the six-category feed list. A
   check command fetches every feed and reports the dead, stale or empty ones.
2. **Importer:** hourly, for built-in sites and user-added sites that still have a
   subscriber. Reads RSS 2.0, Atom and RSS 1.0. No AI, language filter or article
   scraping. Uses ETag/Last-Modified where offered. Items without a date use the time
   first seen. A failing site does not affect others, and settings shows a note on
   any site that has failed for more than a week.
3. **Stories:** a new collection, separate from the old AI-written articles. Kept 30
   days, then pruned, except saved ones, which keep their cached full text. Items older
   than 30 days are not imported, so pruned stories never return as unread. A site with
   nothing newer shows the date of its last post instead of looking broken **(call)**.
4. **User state:** subscriptions, site choices, read marks, saved stories. Read marks
   are sent in batches and must not cost one database row per story.
5. **Reader:** fetches, cleans and caches a page on first open, keeping pictures,
   links, lists, quotes, code and tables.
6. **Screens:** list, reader, groups and sites, saved, settings. Phone first, then
   desktop.

Safety: all publisher HTML is sanitised against an allowlist before it is shown.
Fetches of user-supplied or article addresses allow only public http(s) hosts,
recheck each redirect, and have size and time limits. Cap user-added sites at 100
per user.

## What happens to the old app

- The old pages, endpoints, scheduled jobs and AI code listed under non-goals are
  removed. Git history keeps them. Old page addresses redirect to the list.
- Old database tables and stored files are left untouched; nothing is migrated or
  deleted **(call)**. The old retention job stops, since nothing writes to them.
- Extension source stays in the repo, but its server endpoints go, so an installed
  copy will not work **(call; it has not worked since the shutdown)**.
- The name Ugly News stays. The owner moved the address to news.ugly.bot on 2026-12-15; ugly.press is not served.

## Starting catalog

728 sites in 63 groups, listed with their feed addresses in
[shared/reader/catalog.json](../../../shared/reader/catalog.json). Each one answered
with a post from the last 30 days on 2026-12-14, tested from a Mac, or had undated
posts. Every feed must pass the check command again from Cloudflare before it ships;
replace or drop failures. Feeds that failed that day but matter (The Guardian's other
sections, CNBC, Serious Eats) are worth retrying from there.

The done checks on 2026-12-14 started from 728 sites. Three feeds failed
`reader:check-feeds` from the Mac, each only some of the time, so their answers were
sampled over about 30 tries each:

- Euronews: `www.euronews.com/rss` answered 406 in 6 of 35 tries. Replaced
  by the publisher's FeedBurner feed, `feeds.feedburner.com/euronews/en/news`, which
  answered all 18 tries and links to euronews.com.
- Newsweek: `www.newsweek.com/rss` answered 406 in 24 of 32 tries, and no other
  Newsweek feed address worked reliably. Dropped from Top news.
- The Guardian World: `www.theguardian.com/world/rss` answered 403 in 30 of 31 tries;
  the Guardian's other section feeds (international, US, Europe) also answered 403 on
  more tries the longer they were tested. Dropped from World.

That leaves 726 sites in 63 groups.

Measured on 2026-12-14, these sites post between 7,000 and 12,000 stories a day. The
median site posts about 4; the busiest post over 100. The 13 groups shown in the mockup
come to 1,700 to 2,700 a day, which nobody can swipe through, so busy sites need a limit.

**Decided by the owner:** keep at most the 25 newest stories a day from each feed. The
importer simply does not save the rest. On 2026-12-14 this affected 106 of 725 feeds and
brought the total to about 5,800 a day, or 1,600 for the 13 mockup groups. Bring a
Trailer, The Hill, Phys.org and Dev.to were the biggest feeds it cut. The six named sites
are all well under 25.

## Background processing

No AI, embeddings or clustering. Everything here is fetching, cleaning and storing.

1. **Check feeds.** The hourly job queues every built-in site, so signed-out visitors can
   browse them, plus user-added sites that someone still follows. Sites that post
   rarely are checked every few hours. Send ETag and Last-Modified: 451 of 726 feeds
   answered "not modified" when tested, which skips parsing.
2. **Save stories.** Store title, link, author, date and the feed's own text, sanitised.
   Write only new stories; never rewrite unchanged ones.
3. **Note the picture, do not fetch it.** Store only the publisher's picture address.
4. **Prepare stories just before they are shown.** When the app builds its list, it asks
   the server to prepare the first 10 or so stories, then keeps about 10 ahead as the
   user moves. The server accepts story ids only, never addresses. For each story it
   fetches the lead picture, resizes it to at most 1,200 px wide (never upscaling),
   converts it to WebP and stores it in R2, once for all readers. Animated GIFs stay
   as they are. If a picture is too large, fails or is missing, the story falls back to
   the publisher's address or to a text-only layout before the reader reaches it.
   For stories whose feed has no full text, it also fetches and cleans the article for
   the next story or two.
5. **Daily clean-up.** Delete stories and their pictures after 30 days, except saved ones.
   Pictures are filed by the story's date (`reader/img/YYYY-MM-DD/`), so the clean-up
   removes whole day folders past 30 days, skipping saved stories' pictures, and nothing
   written late is left behind (owner's suggestion, 2026-12-14).

**Pictures use the Cloudflare Images binding** (owner's decision, 2026-12-14, replacing
the earlier "convert in our own Worker" choice). The binding resizes and converts to WebP
outside the Worker's 128 MB, so very large photos work, and it is billed per unique
transformation: 5,000 a month included, then $0.50 per 1,000. Pictures are prepared only
when a reader is about to see a story, so the count stays small: one daily reader seeing
300 stories is about 9,000 pictures a month, about $2. The 5,000 included are shared by
every app on the account. Our WASM codec below stays as the fallback: under `ugly-app dev`
(no binding in Node) and when the binding fails (for example error 9422, the free limit
reached), for pictures up to 9 MP.

**Watch the cost, and move to a Container when it pays.** Each month, count the pictures
prepared (`scripts/reader/picture-count.ts`: stories with a stored picture, by month first
seen) and check the Images line on the Cloudflare bill. A Cloudflare Container running
libvips costs about $2 to $3 a month when it sleeps between bursts and $3 to $8 when kept
awake, plus the platform work to deploy containers from ugly-app, which it cannot do
today. Plan the switch when Images costs more than about $5 a month for three months in
a row (about 15,000 pictures a month).

**Measured for the fallback codec** (2026-12-14, `scripts/reader/image-spike.ts`, workerd via Miniflare on an
Apple-silicon Mac, 43 real pictures: 37 lead pictures from 24 catalog feeds including
xkcd, SMBC, Uncrate and Bring a Trailer, plus six Wikimedia photos of 11 to 42 MP).
The 35 pictures under the limit converted in a median of 142 ms and at worst 306 ms; a
50 MP WebP took 1.6 s. Output averaged about 70 KB, at most 258 KB. Decoding holds about
4.3 bytes a source pixel in WASM for JPEG and 5 for WebP, plus a 16 MB WebP encoder and
a 4-byte-a-pixel copy in JS. The worst picture under the limit (5.8 MP) peaked at 55 MB
of WASM and about 81 MB with its JS buffers; an 11.3 MP photo took 64 MB of WASM and
114 MB in all, so `MAX_PIXELS` is 9 MP (about 100 MB in all); larger pictures use the
publisher's address. Three findings shaped the code: @jsquash/resize used 9 to 44 bytes a
pixel (300 MB for 12 MP), so resizing is plain JS; @jsquash/png keeps about 10 bytes a
pixel for good, so PNG decoding is plain JS on DecompressionStream; and WASM memory never
shrinks, so a codec instance a large picture has grown is dropped rather than reused.
Dropped instances are freed only by a full GC, which workerd did not run on its own:
after every picture in one isolate, up to 154 MB of dropped WASM memory was still
waiting, against 75 MB when a GC ran before each picture. Comics stay legible at full
width.

### Estimated monthly cost

List prices on 2026-12-14, ignoring included allowances because other apps share them. The
$5 Workers plan is already paid for. Assumes about 20 database writes per story including
its deletion, 0.3 s per picture conversion, and one reader seeing 300 stories a day.

| | 13 groups, 245 feeds | All 725 feeds |
|---|---|---|
| Stories a day, with the 25 limit | 1,585 | 5,798 |
| Hourly feed checks | $0.45 | $1.30 |
| Saving and deleting stories | $0.95 | $3.50 |
| Database storage | $0.30 | $0.75 |
| Pictures, prepared when shown (Images binding) | $0 to $2 | $0 to $2 |
| **Total** | **about $1.80** | **about $5.60** |

Pictures: the first 5,000 a month are included; past that, each reader who sees different
stories adds up to about $4.50 a month (300 new pictures a day at $0.50 per 1,000).

## How we know it is done

- A live check shows current stories from all six named sites, and xkcd comics
  readable in the list.
- Automated tests cover each feed format, items without text, items without dates,
  subscription rules and the read-marking rules above.
- A browser test at phone size scrolls, closes, reopens and sees only unread stories.
- Reader view is tried on every catalog site, and each is recorded as full article
  or preview only. After any future deploy, repeat it from production.
- Importing and reading make no AI calls.

## Left to the builder

Storage layout, page clean-up method, list virtualisation, batching intervals,
endpoint shapes, and whether to upgrade `ugly-app` first (0.1.1084 is installed;
0.1.1133 is current).

The look was approved by the owner on 2026-12-14: the Cobalt and butter colors, Mixed
layout, and up to four stories per page on computers. Night plum is the suggested dark mode
**(call)**. The clickable mockup is at
https://claude.ai/artifact/2qTmPQPVA1ASVhW5KS1bhj. Its source is in
[2026-12-14-reader-mockup/](2026-12-14-reader-mockup/).
