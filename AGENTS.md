> **Live at https://news.ugly.bot (since 2026-12-15).** The app was retired on 2026-10-25 (ugly.press was
> shut down) and came back on the owner's go-ahead as the simple reader below, on a new address.
> ugly.press is not served.

# Agent pointer

This is an **ugly-app child app**. It has no `docker-compose.yml` and no `.env`. Infra (Postgres, NATS, storage, vector search) is provisioned by ugly.bot and reached over a WebSocket called the DataProxy.

Before doing infra / data / migration work:

1. **Run `npx ugly-app doctor`** — single-command diagnostic. It reports `.uglyapp` state, auth token presence, DataProxy connectivity, and pending migrations, plus the obvious next step.
2. **Read `node_modules/ugly-app/AGENTS.md`** — the framework's own agent guide. Covers the config model, CLI catalog, seed-script pattern (`bootstrapInfra()`), and common failure modes.

Everything a human or LLM agent needs to know about the framework is in those two places. Prefer them over grepping `node_modules/ugly-app/dist` source.

# The simple reader (built 2026-12-14, live 2026-12-15)

Ugly News is being rebuilt as a Feedly/Flipboard-style reader: real posts from catalog sites,
no AI except embeddings for grouping. The design is `docs/superpowers/specs/2026-12-14-simple-reader-design.md`.

Story grouping (built 2026-12-16, spec `docs/superpowers/specs/2026-12-16-story-grouping-design.md`):
an hourly pass (`server/reader/clusterPass.ts`, queued after the last feed batch) embeds new
stories (OpenAI text-embedding-3-small, 512 dims, via `createEmbeddingClient`; the only AI
call apart from newsletters below, enforced by `tests/unit/reader/no-ai.test.ts`) and files them into global clusters
(`server/reader/cluster.ts`). Each user sees a cluster through their own sites
(`server/reader/stories.ts`). Tune thresholds with `scripts/reader/cluster-local.ts` on a
copy of prod stories in `local/`.

- `shared/reader/catalog.json` holds the groups and built-in sites; `shared/reader/catalog.ts`
  turns it into ids (a site is identified by its feed address).
- `server/reader/` holds the importer (`ingest.ts`, `parseFeed.ts`), picture preparation
  (`prepare.ts`: the Images binding, the WASM codec as fallback), read marks, prefs and
  retention. Every outside fetch goes through `safeFetch.ts`; all feed HTML through
  `sanitize.ts`. **The server never fetches a story's page** (removed 2026-12-15: Cloudflare
  addresses got 403s and paywalls).
- Full stories for summary-only feeds are read **only inside Ugly Studio** (desktop, iOS,
  Android): `client/reader/studioArticle.ts` asks `native.browse.extract` for the rendered
  page (a hidden webview on the user's own session), and `pageArticle.ts` (lazy-loaded)
  runs Readability and DOMPurify. Desktop Studio pre-grants `browse` to news.ugly.bot
  (`SCOPED_GRANTS` in ugly-studio's `electron/ugly-register.ts`); the phone apps allow
  `*.ugly.bot` themselves, and ugly-app 0.1.1143+ keeps `browse` on the phone instead of
  sending it to a paired desktop. In a plain browser the reader shows the feed summary and
  "See original", plus a small Ugly Studio ad on a computer (none on phones: Studio's phone
  apps are not in the stores).
- `client/pages/HomePage.tsx` is the reader (phone pager, computer pages); groups and
  settings have their own pages. On a phone (under 900 px) the home page is a tab shell
  (`client/reader/PhoneTabs.tsx`, bar in `PhoneTabBar.tsx`, added 2026-12-16): Feed is the
  pager (kept mounted, so it keeps its page), Follow / Saved / Settings render
  `GroupsPage` / `SettingsPage` with their `tabbed` prop, and tapping Feed again opens the
  menu. Prefs changes reach the open reader through `client/reader/siteDrops.ts`.

Checks, all from the repo root (they fetch from publishers, 8 at a time):

- `pnpm run reader:check-feeds`: every catalog feed; exits 1 on any dead feed.
- `pnpm run reader:live-check`: imports the six sites the owner named into
  `local/live-check.db` and checks for recent stories and full-width xkcd pictures.
- `pnpm exec tsx scripts/reader/ingest-local.ts [siteId ...]`: one import into a local file.

## Newsletters (2026-12-17)

Every newsletter is sent to one address, inbox@news.ugly.bot (`shared/inboundEmail.ts`).
`server/reader/newsletter.ts` files each email: sign-up mail is confirmed by opening its
link; mail from a person is forwarded to the owner; list mail is read by Claude Haiku 5.5
(`server/reader/newsletterRead.ts` builds the prompt and checks the JSON answer;
`newsletterAi.ts` is the only text-model call in the app, owner's decision "AI for
newsletters only"). Welcome, onboarding and promotional mail is skipped; news is split into
one story per item, in the email's own words, with the item's own link and picture. If the
model fails, the whole issue is filed as one story (never a welcome, by subject). Each
sender becomes a site in the Newsletters group (`readerNewsletter`, ids `n_<hash>`).

