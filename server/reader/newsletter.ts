// Newsletter issues, received by email. Each catalog newsletter has its own
// address on news.ugly.bot (shared/inboundEmail.ts); ugly-app routes its mail
// to the Worker, and each issue becomes one story of that site, like a feed
// item. No AI: the email's own HTML, sanitised.
//
// Sign-up mail (confirm your address, welcome) is not a story: it goes to the
// owner, who clicks the link once, by hand.
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import { collections } from '../../shared/collections';
import { catalog, type CatalogSite } from '../../shared/reader/catalog';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { describeError, toStory } from './ingest';
import { usableImage, type ParsedItem } from './parseFeed';
import { loadFragment } from './sanitize';
import { guidHashOf } from './select';

/** Sign-up mail: confirm, verify, activate, welcome. Forwarded, not posted. */
const SIGN_UP =
  /\b(confirm|confirmation|verify|verification|activate|double opt-?in|welcome|you're in|you are in|subscribed)\b/i;

/** A link to the issue on the web: "View in browser", "Read online" and the like. */
const WEB_VERSION =
  /\b(view|read|open|see)\b.{0,20}\b(browser|online|on the web|web version|website)\b/i;

/** A picture narrower than this is a logo or an icon, not the issue's picture. */
const MIN_PICTURE_WIDTH = 300;

export type NewsletterResult =
  | { kind: 'story'; siteId: string; storyId: string; saved: boolean }
  | { kind: 'sign-up'; siteId: string }
  | { kind: 'unknown-address' };

export interface NewsletterDeps {
  db: ReaderDb;
  now: number;
  /** Sends sign-up mail on to the owner. */
  forward: (site: CatalogSite, mail: ReceivedEmail) => Promise<void>;
}

const siteByEmail = new Map(
  catalog.sites.flatMap((s) => (s.email ? [[s.email, s] as const] : [])),
);

export function newsletterSite(localPart: string): CatalogSite | null {
  return siteByEmail.get(localPart.toLowerCase()) ?? null;
}

export function isSignUpMail(mail: Pick<ReceivedEmail, 'subject'>): boolean {
  return SIGN_UP.test(mail.subject);
}

/** The issue's web version, when the email links to one. */
export function webVersionUrl(html: string): string | null {
  if (!/<a\b/i.test(html)) return null;
  const $ = loadFragment(html);
  for (const a of $('a').toArray()) {
    const href = a.attribs.href?.trim();
    if (!href || !/^https?:\/\//i.test(href)) continue;
    if (WEB_VERSION.test($(a).text().replace(/\s+/g, ' '))) return href;
  }
  return null;
}

/** The first picture wide enough to be the issue's own (not a logo, a pixel or an icon). */
export function issuePicture(html: string): string | null {
  if (!/<img/i.test(html)) return null;
  const $ = loadFragment(html);
  for (const img of $('img').toArray()) {
    const width = Number(img.attribs.width ?? '0');
    if (!(width >= MIN_PICTURE_WIDTH)) continue;
    const url = usableImage(
      img.attribs.src,
      'https://news.ugly.bot/',
      img.attribs.width,
      img.attribs.height,
    );
    if (url) return url;
  }
  return null;
}

/** Plain text as minimal HTML, for an email with no HTML part. */
function textHtml(text: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

/**
 * The issue as a feed item. Its guid is the Message-ID (else subject and
 * date); its link is the web version, else the site with the issue's hash, so
 * issues never collide as duplicates.
 */
export function issueItem(
  site: CatalogSite,
  mail: ReceivedEmail,
  now: number,
): ParsedItem {
  const html = mail.html ?? (mail.text ? textHtml(mail.text) : '');
  const guid =
    mail.messageId ?? `${mail.subject}|${mail.date ?? ''}|${mail.from}`;
  const fallback = new URL(site.siteUrl);
  fallback.searchParams.set('issue', guidHashOf(guid));
  return {
    guid,
    url: webVersionUrl(html) ?? fallback.toString(),
    title: mail.subject || `${site.name} issue`,
    author: mail.fromName || null,
    publishedAt: mail.date === null ? null : Math.min(mail.date, now),
    html,
    imageUrl: issuePicture(html),
  };
}

/** Files one received email: a story, a sign-up to forward, or nothing. */
export async function receiveNewsletter(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
): Promise<NewsletterResult> {
  const site = newsletterSite(mail.localPart);
  if (!site) {
    console.warn(`[newsletter] mail to an unknown address: ${mail.to}`);
    return { kind: 'unknown-address' };
  }
  if (isSignUpMail(mail)) {
    console.log(`[newsletter] sign-up mail for ${site.id}: ${mail.subject}`);
    try {
      await deps.forward(site, mail);
    } catch (error) {
      console.error(
        `[newsletter] could not forward sign-up mail for ${site.id}: ${describeError(error)}`,
      );
    }
    return { kind: 'sign-up', siteId: site.id };
  }
  const item = issueItem(site, mail, deps.now);
  const story = toStory(site.id, item, item.url!, deps.now);
  const saved = await withD1Retry(() =>
    deps.db.setDoc(collections.readerStory, story, { skipIfExists: true }),
  );
  console.log(
    `[newsletter] ${saved ? 'filed' : 'already had'} ${site.id}: ${story.title}`,
  );
  return { kind: 'story', siteId: site.id, storyId: story._id, saved };
}
