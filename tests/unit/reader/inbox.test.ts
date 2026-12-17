import { describe, expect, it, vi } from 'vitest';
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import type { ReaderDb } from '../../../server/reader/db';
import {
  describeResult,
  isOwner,
  KEEP,
  logInboxMail,
  readerInbox,
  readerInboxMail,
} from '../../../server/reader/inbox';
import type { ReaderInboxMail } from '../../../shared/reader/types';

const NOW = Date.UTC(2026, 11, 17, 20);

function mail(over: Partial<ReceivedEmail> = {}): ReceivedEmail {
  return {
    to: 'inbox@news.ugly.bot',
    localPart: 'inbox',
    envelopeFrom: 'b@x.example',
    from: 'crew@x.example',
    fromName: 'X Daily',
    subject: 'Hello',
    messageId: 'm1@x.example',
    date: NOW,
    html: null,
    text: 'Plain <b>',
    headers: {},
    rawSize: 10,
    ...over,
  };
}

function fakeDb(count: number) {
  let docs: ReaderInboxMail[] = Array.from({ length: count }, (_, i) => ({
    _id: `old${i}`,
    receivedAt: NOW - (i + 1) * 1000,
  })) as ReaderInboxMail[];
  const db = {
    setDoc: vi.fn(async (_c: unknown, d: ReaderInboxMail) => {
      docs.push(d);
      return true;
    }),
    getDocs: vi.fn(
      async (
        _c: unknown,
        _f: unknown,
        o: { skip?: number; limit?: number },
      ) => {
        const sorted = [...docs].sort((a, b) => b.receivedAt - a.receivedAt);
        return sorted.slice(o.skip ?? 0, (o.skip ?? 0) + (o.limit ?? 1e9));
      },
    ),
    getDoc: vi.fn(
      async (_c: unknown, id: string) => docs.find((d) => d._id === id) ?? null,
    ),
    deleteDoc: vi.fn(async (_c: unknown, id: string) => {
      docs = docs.filter((d) => d._id !== id);
    }),
  } as unknown as ReaderDb;
  return { db, docs: () => docs };
}

describe('the inbox log', () => {
  it('describes each outcome', () => {
    expect(
      describeResult({
        kind: 'stories',
        siteId: 'n_1',
        storyIds: ['a', 'b'],
        titles: ['A', 'B'],
        saved: 1,
      }),
    ).toEqual({
      outcome: 'stories',
      detail: '2 stories (1 new)',
      siteId: 'n_1',
      titles: ['A', 'B'],
    });
    expect(
      describeResult({ kind: 'sign-up', confirmed: false, detail: 'HTTP 404' })
        .detail,
    ).toBe('NOT confirmed: HTTP 404');
    expect(describeResult({ kind: 'error', message: 'boom' })).toMatchObject({
      outcome: 'error',
      detail: 'boom',
    });
  });

  it('logs an email, keeps its text safe, and keeps only the newest', async () => {
    const { db, docs } = fakeDb(KEEP);
    await logInboxMail(
      db,
      mail(),
      { kind: 'skipped', reason: 'not news' },
      NOW,
    );
    expect(docs()).toHaveLength(KEEP);
    const newest = docs().find((d) => d.receivedAt === NOW)!;
    expect(newest).toMatchObject({
      outcome: 'skipped',
      detail: 'not news',
      subject: 'Hello',
      html: '<pre style="white-space:pre-wrap">Plain &lt;b&gt;</pre>',
    });
    expect(docs().some((d) => d._id === `old${KEEP - 1}`)).toBe(false);
  });

  it('is for owners only', async () => {
    const { db } = fakeDb(2);
    expect(isOwner('u1', 'u0, u1')).toBe(true);
    expect(isOwner('u2', 'u0, u1')).toBe(false);
    expect(isOwner('u1', undefined)).toBe(false);
    await expect(readerInbox(db, false, () => null)).rejects.toThrow(/owner/);
    await expect(readerInboxMail(db, false, 'old0')).rejects.toThrow(/owner/);
    const { mails } = await readerInbox(db, true, () => 'Site');
    expect(mails.map((m) => m._id)).toEqual(['old0', 'old1']);
  });
});
