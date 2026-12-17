// The addresses this app takes mail at, as local parts on news.ugly.bot: one
// per newsletter in the catalog. `ugly-app deploy` keeps a Cloudflare Email
// Routing rule for each, sending its mail to the Worker
// (server/reader/newsletter.ts files each issue as a story).
import { catalog } from './reader/catalog';

export const inboundEmailAddresses: string[] = catalog.sites.flatMap((s) =>
  s.email ? [s.email] : [],
);
