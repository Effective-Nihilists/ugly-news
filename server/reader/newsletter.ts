// Newsletter issues, received by email. Every newsletter is sent to one
// address, inbox@news.ugly.bot (shared/inboundEmail.ts); ugly-app routes its
// mail to the Worker. Each sender becomes a site of its own in the Newsletters
// group the first time an issue arrives (readerNewsletter), and each issue
// becomes one story of that site, like a feed item. No AI: the email's own
// HTML, sanitised.
//
// Sign-up mail (confirm your address) is confirmed here: the confirm link is
// opened by the server. The owner gets a copy either way, saying whether it
// worked, so a sign-up that needs a button press can be finished by hand.
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import {
  catalog,
  NEWSLETTER_INBOX,
  registerNewsletters,
  type CatalogSite,
  type NewsletterSite,
} from '../../shared/reader/catalog';
import type { ReaderNewsletter } from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { describeError, toStory } from './ingest';
import type { ReadEmail } from './newsletterAi';
import {
  digestEmail,
  parseReading,
  READ_SYSTEM,
  readPrompt,
  type IssueReading,
  type ReadStory,
} from './newsletterRead';
import { usableImage, type ParsedItem } from './parseFeed';
import { loadFragment } from './sanitize';
import { safeFetch } from './safeFetch';
import { guidHashOf, stableHash } from './select';

/** Sign-up mail by its subject: confirm, verify, activate. Not a story. */
const SIGN_UP =
  /\b(confirm|confirmation|verify|verification|activate|double opt-?in)\b/i;

/**
 * Welcome and onboarding mail by its subject, for when the model cannot be
 * asked: skipped, never a story.
 */
const WELCOME =
  /\b(welcome|you're in|you are in|you're subscribed|thanks for (subscribing|signing up|joining)|getting started|get started|free resources|your (free )?(gift|guide|download|bonus))\b/i;

/** A confirm link, by its text or its address. */
const CONFIRM =
  /\b(confirm|verify|activate|opt-?in|yes,? (sign me up|subscribe|i want)|complete (your )?(sign-?up|subscription)|subscribe)/i;
/** Links that look like confirm links but are not. */
const NOT_CONFIRM =
  /unsubscribe|opt-?out|preferences|manage|privacy|terms|policy|help|support|contact|view in browser/i;

/** A link to the issue on the web: "View in browser", "Read online" and the like. */
const WEB_VERSION =
  /\b(view|read|open|see)\b.{0,20}\b(browser|online|on the web|web version|website)\b/i;

/** A picture narrower than this is a logo or an icon, not the issue's picture. */
const MIN_PICTURE_WIDTH = 300;

/** How long the server trusts its list of newsletters before reading it again. */
const REGISTRY_TTL_MS = 60_000;

export type NewsletterResult =
  | {
      kind: 'stories';
      siteId: string;
      storyIds: string[];
      titles: string[];
      saved: number;
    }
  | { kind: 'skipped'; reason: string }
  | { kind: 'sign-up'; confirmed: boolean; detail: string }
  | { kind: 'not-a-newsletter' }
  | { kind: 'unknown-address' };

export interface ConfirmResult {
  ok: boolean;
  /** What happened, for the owner: "HTTP 200", "refused: ...". */
  detail: string;
}

export interface NewsletterDeps {
  db: ReaderDb;
  now: number;
  /** Opens a confirm link (GET, public hosts only). */
  confirm: (url: string) => Promise<ConfirmResult>;
  /** Asks the text model (newsletterAi.ts); its answer is checked here. */
  read: ReadEmail;
  /** Sends the mail on to the owner, with a note on top. */
  forward: (note: string, mail: ReceivedEmail) => Promise<void>;
}

// ─── The newsletter registry ─────────────────────────────────────────────────

let loadedAt = -Infinity;
let loading: Promise<void> | null = null;

function siteOf(doc: ReaderNewsletter): NewsletterSite {
  return { id: doc._id, name: doc.name, siteUrl: doc.siteUrl };
}

/**
 * Registers every stored newsletter in the catalog (at most once a minute),
 * so lookups by site id know them. Call before anything that reads the
 * catalog for a user. A failed read leaves the last list in place.
 */
export async function ensureNewsletters(
  db: ReaderDb,
  now = Date.now(),
): Promise<void> {
  if (now - loadedAt < REGISTRY_TTL_MS) return;
  loading ??= (async () => {
    try {
      const docs: ReaderNewsletter[] = [];
      for (let skip = 0; ; skip += 500) {
        const page = await withD1Retry(() =>
          db.getDocs(collections.readerNewsletter, {}, { limit: 500, skip }),
        );
        docs.push(...page);
        if (page.length < 500) break;
      }
      registerNewsletters(docs.map(siteOf));
      loadedAt = now;
    } catch (error) {
      console.error(
        `[newsletter] could not read the newsletters: ${describeError(error)}`,
      );
    } finally {
      loading = null;
    }
  })();
  await loading;
}

/** Every registered newsletter, for the client. */
export function listNewsletters(): NewsletterSite[] {
  return catalog.sites.flatMap((s) =>
    s.email ? [{ id: s.id, name: s.name, siteUrl: s.siteUrl }] : [],
  );
}

/** Forget the registry's read time (tests). */
export function resetNewsletterRegistry(): void {
  loadedAt = -Infinity;
}

// ─── Who sent it ────────────────────────────────────────────────────────────

function header(mail: ReceivedEmail, name: string): string | null {
  const v = mail.headers[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function fromDomain(mail: ReceivedEmail): string | null {
  const at = mail.from.lastIndexOf('@');
  if (at < 0) return null;
  const d = mail.from
    .slice(at + 1)
    .toLowerCase()
    .replace(/[>\s]+$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : null;
}

/**
 * What makes a sender one newsletter: its List-Id, else its From address. A
 * newsletter that sends from several addresses under one List-Id stays one
 * site.
 */
export function newsletterKey(mail: ReceivedEmail): string {
  const listId = header(mail, 'list-id');
  const inBrackets = listId?.match(/<([^>]+)>/)?.[1];
  const id = (inBrackets ?? listId)?.trim().toLowerCase();
  return id ? `list:${id}` : `from:${mail.from.trim().toLowerCase()}`;
}

export function newsletterIdOf(key: string): string {
  return `n_${stableHash(key)}`;
}

/** Mail from a list (List-Unsubscribe or List-Id): a newsletter, not a person. */
export function isListMail(mail: ReceivedEmail): boolean {
  return (
    header(mail, 'list-unsubscribe') !== null ||
    header(mail, 'list-id') !== null
  );
}

/** The site's name: the From name, else the List-Id's words, else the domain. */
export function newsletterName(mail: ReceivedEmail): string {
  const from = mail.fromName?.replace(/^["']|["']$/g, '').trim();
  if (from) return from.slice(0, 80);
  const listId = header(mail, 'list-id');
  const words = listId
    ?.replace(/<[^>]*>/g, '')
    .replace(/"/g, '')
    .trim();
  if (words) return words.slice(0, 80);
  return fromDomain(mail) ?? mail.from;
}

/** The sender's web site: its From domain, less a mail-only subdomain. */
export function newsletterSiteUrl(mail: ReceivedEmail): string {
  const listHost = header(mail, 'list-id')
    ?.match(/<([a-z0-9.-]+\.[a-z]{2,})>/i)?.[1]
    ?.toLowerCase();
  // A hosted newsletter (Substack): its own site is the List-Id's host.
  if (listHost?.endsWith('.substack.com')) return `https://${listHost}/`;
  const domain = fromDomain(mail);
  if (!domain) return 'https://news.ugly.bot/';
  const parts = domain.split('.');
  const bare =
    parts.length > 2 &&
    /^(mail|email|e|em|news|newsletter|newsletters|send|m|mg|hello|info|updates)$/.test(
      parts[0]!,
    )
      ? parts.slice(1).join('.')
      : domain;
  return `https://${bare}/`;
}

/** The newsletter this mail is from: known, or made now. */
async function newsletterFor(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
): Promise<CatalogSite> {
  const id = newsletterIdOf(newsletterKey(mail));
  const known = catalog.siteById.get(id);
  if (known) return known;
  const doc: ReaderNewsletter = (await withD1Retry(() =>
    deps.db.getDoc(collections.readerNewsletter, id),
  )) ?? {
    _id: id,
    key: newsletterKey(mail),
    name: newsletterName(mail),
    siteUrl: newsletterSiteUrl(mail),
    from: mail.from.toLowerCase(),
    createdAt: deps.now,
    ...dbDefaults(),
  };
  const made = await withD1Retry(() =>
    deps.db.setDoc(collections.readerNewsletter, doc, { skipIfExists: true }),
  );
  if (made) console.log(`[newsletter] new newsletter ${id}: ${doc.name}`);
  registerNewsletters([siteOf(doc)]);
  return catalog.siteById.get(id)!;
}

export function isSignUpMail(mail: Pick<ReceivedEmail, 'subject'>): boolean {
  return SIGN_UP.test(mail.subject);
}

/** The link that confirms a sign-up, when the email has one. */
export function confirmLink(
  mail: Pick<ReceivedEmail, 'html' | 'text'>,
): string | null {
  const html = mail.html ?? '';
  if (/<a\b/i.test(html)) {
    const $ = loadFragment(html);
    const links = $('a')
      .toArray()
      .map((a) => ({
        href: a.attribs.href?.trim() ?? '',
        text: $(a).text().replace(/\s+/g, ' ').trim(),
      }))
      .filter((l) => /^https:\/\//i.test(l.href));
    const byText = links.find(
      (l) => CONFIRM.test(l.text) && !NOT_CONFIRM.test(l.text),
    );
    if (byText) return byText.href;
    const byHref = links.find(
      (l) => CONFIRM.test(l.href) && !NOT_CONFIRM.test(l.href),
    );
    if (byHref) return byHref.href;
  }
  for (const url of (mail.text ?? '').match(/https:\/\/[^\s<>"')]+/g) ?? []) {
    if (CONFIRM.test(url) && !NOT_CONFIRM.test(url)) return url;
  }
  return null;
}

const CONFIRM_FETCH = { timeoutMs: 15_000, maxBytes: 2_000_000 };

/** Opens a confirm link the way a click would: GET, following redirects. */
export async function openConfirmLink(
  url: string,
  fetcher: typeof safeFetch = safeFetch,
): Promise<ConfirmResult> {
  const res = await fetcher(url, CONFIRM_FETCH);
  const host = new URL(res.url).host;
  return {
    ok: res.status >= 200 && res.status < 400,
    detail: `HTTP ${res.status} from ${host}`,
  };
}

async function signUp(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
): Promise<NewsletterResult> {
  const link = confirmLink(mail);
  let result: ConfirmResult = { ok: false, detail: 'no confirm link found' };
  if (link) {
    try {
      result = await deps.confirm(link);
    } catch (error) {
      result = { ok: false, detail: describeError(error) };
    }
  }
  console.log(
    `[newsletter] sign-up mail from ${mail.from}: ${result.ok ? 'confirmed' : `not confirmed (${result.detail})`}`,
  );
  const note = result.ok
    ? `Confirmed automatically: opened the confirm link (${result.detail}). If the page wanted a button pressed, finish it below.`
    : `Not confirmed automatically (${result.detail}). Click the confirm link below to finish.`;
  await forwardSafely(deps, note, mail);
  return { kind: 'sign-up', confirmed: result.ok, detail: result.detail };
}

async function forwardSafely(
  deps: NewsletterDeps,
  note: string,
  mail: ReceivedEmail,
): Promise<void> {
  try {
    await deps.forward(note, mail);
  } catch (error) {
    console.error(
      `[newsletter] could not forward mail from ${mail.from}: ${describeError(error)}`,
    );
  }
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

export function isWelcomeMail(mail: Pick<ReceivedEmail, 'subject'>): boolean {
  return WELCOME.test(mail.subject);
}

/** What the model makes of the email; null when it could not be asked or answered badly. */
async function readIssue(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
): Promise<IssueReading | null> {
  const digest = digestEmail(mail.html, mail.text);
  try {
    const raw = await deps.read(READ_SYSTEM, readPrompt(mail, digest));
    const reading = parseReading(raw, digest);
    if (!reading)
      console.error(
        `[newsletter] the model's answer for "${mail.subject}" was not the JSON asked for: ${raw.slice(0, 300)}`,
      );
    return reading;
  } catch (error) {
    console.error(
      `[newsletter] could not read "${mail.subject}" with the model: ${describeError(error)}`,
    );
    return null;
  }
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * One story of an issue as a feed item: the email's own words, a link to the
 * item's source (else the issue's web version, else the site with the
 * issue's and the item's hash), and the item's picture.
 */
export function storyItem(
  site: CatalogSite,
  mail: ReceivedEmail,
  story: ReadStory,
  index: number,
  now: number,
): ParsedItem {
  const base =
    mail.messageId ?? `${mail.subject}|${mail.date ?? ''}|${mail.from}`;
  const guid = `${base}#${index}`;
  const web = mail.html ? webVersionUrl(mail.html) : null;
  const fallback = new URL(site.siteUrl);
  fallback.searchParams.set('issue', guidHashOf(guid));
  const body = story.paragraphs.map((p) => `<p>${escapeText(p)}</p>`);
  if (web)
    body.push(
      `<p><a href="${escapeText(web)}">Read the whole ${escapeText(site.name)} issue</a></p>`,
    );
  return {
    guid,
    url: story.url ?? web ?? fallback.toString(),
    title: story.title,
    author: mail.fromName || null,
    publishedAt: mail.date === null ? null : Math.min(mail.date, now),
    html: body.join('\n'),
    imageUrl: story.imageUrl,
  };
}

async function fileItems(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
  items: (site: CatalogSite) => ParsedItem[],
): Promise<NewsletterResult> {
  await ensureNewsletters(deps.db, deps.now);
  const site = await newsletterFor(deps, mail);
  const storyIds: string[] = [];
  const titles: string[] = [];
  let saved = 0;
  for (const item of items(site)) {
    const story = toStory(site.id, item, item.url!, deps.now);
    const made = await withD1Retry(() =>
      deps.db.setDoc(collections.readerStory, story, { skipIfExists: true }),
    );
    storyIds.push(story._id);
    titles.push(story.title);
    if (made) saved++;
    console.log(
      `[newsletter] ${made ? 'filed' : 'already had'} ${site.id}: ${story.title}`,
    );
  }
  return { kind: 'stories', siteId: site.id, storyIds, titles, saved };
}

function skip(mail: ReceivedEmail, reason: string): NewsletterResult {
  console.log(
    `[newsletter] skipped "${mail.subject}" from ${mail.from}: ${reason}`,
  );
  return { kind: 'skipped', reason };
}

/**
 * Files one received email. Sign-up mail is confirmed; mail from a person is
 * forwarded; list mail is read by the model: welcome, promotions and the like
 * are skipped, and news becomes one story per item.
 */
export async function receiveNewsletter(
  deps: NewsletterDeps,
  mail: ReceivedEmail,
): Promise<NewsletterResult> {
  if (mail.localPart.toLowerCase() !== NEWSLETTER_INBOX) {
    console.warn(`[newsletter] mail to an unknown address: ${mail.to}`);
    return { kind: 'unknown-address' };
  }
  if (isSignUpMail(mail)) return signUp(deps, mail);
  if (!isListMail(mail)) {
    // A person, not a list: no site for it, but the owner sees it.
    console.log(`[newsletter] not list mail, forwarded: ${mail.from}`);
    await forwardSafely(
      deps,
      'This came to the newsletter inbox but is not from a mailing list, so it was not added to the reader.',
      mail,
    );
    return { kind: 'not-a-newsletter' };
  }
  const reading = await readIssue(deps, mail);
  if (!reading) {
    // The model failed: never lose an issue, but never post a welcome.
    if (isWelcomeMail(mail)) return skip(mail, 'welcome mail (by subject)');
    return fileItems(deps, mail, (site) => [issueItem(site, mail, deps.now)]);
  }
  if (reading.kind === 'sign-up') return signUp(deps, mail);
  if (reading.kind === 'other') return skip(mail, 'not news');
  if (reading.stories.length === 0) return skip(mail, 'no news items');
  return fileItems(deps, mail, (site) =>
    reading.stories.map((s, i) => storyItem(site, mail, s, i, deps.now)),
  );
}
