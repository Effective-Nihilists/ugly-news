// The address this app takes mail at, on news.ugly.bot. `ugly-app deploy`
// keeps a Cloudflare Email Routing rule for it, sending its mail to the
// Worker (server/reader/newsletter.ts). Every newsletter is sent to the one
// address; the sender tells them apart (owner, 2026-12-17).
import { NEWSLETTER_INBOX } from './reader/catalog';

export const inboundEmailAddresses: string[] = [NEWSLETTER_INBOX];
