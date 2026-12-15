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
no AI anywhere. The design is `docs/superpowers/specs/2026-12-14-simple-reader-design.md`.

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
  settings have their own pages.

Checks, all from the repo root (they fetch from publishers, 8 at a time):

- `pnpm run reader:check-feeds`: every catalog feed; exits 1 on any dead feed.
- `pnpm run reader:live-check`: imports the six sites the owner named into
  `local/live-check.db` and checks for recent stories and full-width xkcd pictures.
- `pnpm exec tsx scripts/reader/ingest-local.ts [siteId ...]`: one import into a local file.
