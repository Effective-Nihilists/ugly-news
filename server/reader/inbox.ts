// The newsletter inbox's log: every email that came to inbox@news.ugly.bot,
// with what happened to it, for the owner's inbox page. Only the newest
// KEEP are kept, emails included, so the log never grows.
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import { dbDefaults } from 'ugly-app/shared';
import { collections } from '../../shared/collections';
import type { ReaderInboxMail } from '../../shared/reader/types';
import { withD1Retry } from './d1-retry';
import type { ReaderDb } from './db';
import { describeError } from './ingest';
import type { NewsletterResult } from './newsletter';

/** How many emails the log keeps. */
export const KEEP = 100;
/** The longest email body kept (characters). */
const MAX_HTML = 300_000;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The log's words for an outcome. */
export function describeResult(
  result: NewsletterResult | { kind: 'error'; message: string },
): {
  outcome: ReaderInboxMail['outcome'];
  detail: string;
  siteId: string | null;
  titles: string[];
} {
  switch (result.kind) {
    case 'stories':
      return {
        outcome: 'stories',
        detail: `${result.titles.length} stor${result.titles.length === 1 ? 'y' : 'ies'} (${result.saved} new)`,
        siteId: result.siteId,
        titles: result.titles,
      };
    case 'skipped':
      return {
        outcome: 'skipped',
        detail: result.reason,
        siteId: null,
        titles: [],
      };
    case 'sign-up':
      return {
        outcome: 'sign-up',
        detail: `${result.confirmed ? 'confirmed' : 'NOT confirmed'}: ${result.detail}`,
        siteId: null,
        titles: [],
      };
    case 'not-a-newsletter':
      return {
        outcome: 'not-a-newsletter',
        detail: 'not from a mailing list; forwarded to the owner',
        siteId: null,
        titles: [],
      };
    case 'unknown-address':
      return {
        outcome: 'unknown-address',
        detail: 'not sent to the inbox address',
        siteId: null,
        titles: [],
      };
    case 'error':
      return {
        outcome: 'error',
        detail: result.message,
        siteId: null,
        titles: [],
      };
  }
}

/** Writes one email to the log and drops the oldest past KEEP. Never throws. */
export async function logInboxMail(
  db: ReaderDb,
  mail: ReceivedEmail,
  result: NewsletterResult | { kind: 'error'; message: string },
  now: number,
): Promise<void> {
  try {
    const html =
      mail.html ??
      `<pre style="white-space:pre-wrap">${escapeHtml(mail.text ?? '')}</pre>`;
    const doc: ReaderInboxMail = {
      _id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      receivedAt: now,
      to: mail.to,
      from: mail.from,
      fromName: mail.fromName,
      subject: mail.subject,
      ...describeResult(result),
      html: html.slice(0, MAX_HTML),
      ...dbDefaults(),
    };
    await withD1Retry(() => db.setDoc(collections.readerInboxMail, doc));
    const old = await withD1Retry(() =>
      db.getDocs(
        collections.readerInboxMail,
        {},
        { sort: { receivedAt: -1 }, skip: KEEP, limit: 50 },
      ),
    );
    for (const o of old)
      await withD1Retry(() => db.deleteDoc(collections.readerInboxMail, o._id));
  } catch (error) {
    console.error(
      `[newsletter] could not log the email: ${describeError(error)}`,
    );
  }
}

/** The ADMIN_USER_IDS secret (comma-separated) holds the owners. */
export function isOwner(userId: string, adminIds: unknown): boolean {
  return (
    typeof adminIds === 'string' &&
    adminIds
      .split(',')
      .map((s) => s.trim())
      .includes(userId)
  );
}

export type InboxRow = Omit<
  ReaderInboxMail,
  'html' | 'version' | 'created' | 'updated'
> & {
  siteName: string | null;
};

/** The newest emails, without their bodies. Owners only. */
export async function readerInbox(
  db: ReaderDb,
  owner: boolean,
  siteName: (id: string) => string | null,
): Promise<{ mails: InboxRow[] }> {
  if (!owner) throw new Error('Only the owner can see the newsletter inbox');
  const docs = await withD1Retry(() =>
    db.getDocs(
      collections.readerInboxMail,
      {},
      { sort: { receivedAt: -1 }, limit: KEEP },
    ),
  );
  return {
    mails: docs.map((d) => ({
      _id: d._id,
      receivedAt: d.receivedAt,
      to: d.to,
      from: d.from,
      fromName: d.fromName,
      subject: d.subject,
      outcome: d.outcome,
      detail: d.detail,
      siteId: d.siteId,
      titles: d.titles,
      siteName: d.siteId ? siteName(d.siteId) : null,
    })),
  };
}

/** One email's body. Owners only. */
export async function readerInboxMail(
  db: ReaderDb,
  owner: boolean,
  id: string,
): Promise<{ html: string | null }> {
  if (!owner) throw new Error('Only the owner can see the newsletter inbox');
  const doc = await withD1Retry(() =>
    db.getDoc(collections.readerInboxMail, id),
  );
  return { html: doc?.html ?? null };
}
