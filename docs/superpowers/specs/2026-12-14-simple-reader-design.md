# Ugly News as a simple reader: design

Status: draft, waiting for the owner's approval. Items marked **(call)** are the
writer's decisions, not something the owner asked for.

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
- Stories are easily marked read while scrolling the list.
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

### The list

    All · Politics · Gear · Comics          42 unread
    ------------------------------------------------
    [full comic]  Bank Exchange       xkcd · 3h
    [photo]       Great gifts...      Cool Material · 5h
    . read .      Progressive Dems... Politico · 6h
    ------------------------------------------------
                           [Undo]  [Mark all read]

- Newest first, with no ranking. Tabs are the user's groups plus All. A group can be
  narrowed to one site. Unread counts show per group and per site.
- Each row shows picture, title, site, age and the opening of the publisher's text.
  Comics show the full image and its hover text (the `title` attribute) in the list.
- If an item has no text, show its title and picture. Never drop it for that reason.
- The same article address from two feeds appears once per list.

### Marking read

- A story is marked read when its whole row has been on screen and then leaves past
  the top while the user scrolls down. A row taller than the screen counts once its
  bottom edge has been on screen.
- Opening a story marks it read.
- Rows dim but stay in place, so the list never jumps. They are gone at the next
  load or refresh. A "Show read" switch brings them back.
- Scrolling up, programmatic scrolling and loading never mark anything.
- The last rows cannot leave the top, so the end of the list has a "Mark these
  read" button.
- "Mark all read" covers the current tab, up to the moment it was pressed. It and
  scroll marking can be undone: Undo restores the last action, where one
  uninterrupted scroll counts as one action **(call)**.
- Any single story can be marked unread. Scroll marking can be turned off in
  settings **(call)**.
- Marks sync between devices and survive closing the app immediately after
  scrolling. Two devices marking at once must merge, not overwrite.

### Reader view

- Tapping a row always opens reader view: title, site, author, date, text, pictures
  and links as published, with no rewriting.
- If the feed already carries the full post, show it at once. Otherwise show the feed
  text at once, fetch the page the first time someone opens it, and swap in the full
  article when it arrives.
- If the page is blocked or cannot be cleaned up, keep the feed content and say
  "This site only shares a preview." The "See original" button is then the main action.
- "See original" is always visible and opens the publisher's page in a new tab.
- Next and previous move through the list without going back. Back returns to the
  same scroll position.
- A story can be saved for later. Saved stories do not expire **(call)**.
- Full text fetched from a site's page is shown only to signed-in users, and story
  pages are not offered to search engines **(call: this is other people's writing)**.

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
- The name Ugly News and the address ugly.press stay.

## Starting catalog

Every feed must pass the check command before it ships; replace or drop failures.
Sites in the current list that still work move into the closest group.

| Group | Sites |
|---|---|
| Politics | **Politico**, Axios, Semafor, Roll Call, ProPublica, The Bulwark, The Dispatch, The Atlantic Politics, Reason, Talking Points Memo, plus current politics feeds |
| World | Current world feeds, including Deutsche Welle; Politico Europe |
| Business | Current business feeds |
| Tech | Current tech feeds; MIT Technology Review, Daring Fireball, Bleeping Computer |
| Developer | **The Daily WTF**, Hacker News, Lobsters, Slashdot, Hackaday, Simon Willison, LWN, Krebs on Security, Schneier, The Old New Thing |
| Web culture | **Boing Boing**, Kottke, MetaFilter, Neatorama, Laughing Squid, Colossal, Atlas Obscura, Open Culture, 404 Media, Mental Floss, The Awesomer, Pluralistic, Aeon |
| Gear and design | **Uncrate**, **Cool Material**, Gear Patrol, HiConsumption, The Coolector, Bless This Stuff, Werd, Yanko Design, Core77, Design Milk, Dezeen, Hodinkee, Worn & Wound, GearJunkie, Cool Tools, Silodrome, The Autopian, Hypebeast |
| Comics and humor | **xkcd**, SMBC, Dinosaur Comics, Cyanide & Happiness, Work Chronicles, War and Peas, Questionable Content, Penny Arcade, Existential Comics, The Onion, Not Always Right |
| Science | Current science feeds; Quanta, Nautilus, NASA, Space.com, Live Science |
| Gaming | Kotaku, Polygon, Rock Paper Shotgun, Eurogamer, PC Gamer, Aftermath |
| Entertainment | Variety, The Hollywood Reporter, Rolling Stone, Pitchfork, Nerdist |
| Food and home | Eater, The Kitchn, Apartment Therapy, Lifehacker |
| Travel and outdoors | Outside, Conde Nast Traveler, Adventure Journal |
| Sports | ESPN, CBS Sports, Defector |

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

The look is the owner's to decide. Show a clickable mockup of the list, reader and
group picker, and get it approved, before building screens.
