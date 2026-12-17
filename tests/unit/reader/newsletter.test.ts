import { describe, expect, it, vi } from 'vitest';
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import { catalog } from '../../../shared/reader/catalog';
import { inboundEmailAddresses } from '../../../shared/inboundEmail';
import type { ReaderStory } from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import {
  isSignUpMail,
  issueItem,
  issuePicture,
  newsletterSite,
  receiveNewsletter,
  webVersionUrl,
} from '../../../server/reader/newsletter';

const NOW = Date.UTC(2026, 11, 17, 12);

function mail(over: Partial<ReceivedEmail> = {}): ReceivedEmail {
  return {
    to: 'morning-brew@news.ugly.bot',
    localPart: 'morning-brew',
    envelopeFrom: 'bounce@mail.example',
    from: 'crew@morningbrew.com',
    fromName: 'Morning Brew',
    subject: 'Markets slide as rates rise',
    messageId: 'issue-1@morningbrew.com',
    date: NOW - 3_600_000,
    html:
      '<p><a href="https://www.morningbrew.com/daily/issues/1">View in browser</a></p>' +
      '<img src="https://img.example/logo.png" width="120">' +
      '<img src="https://img.example/lead.jpg" width="600" height="300">' +
      '<p>Good morning. Here is the news.</p>',
    text: null,
    headers: {},
    rawSize: 1000,
    ...over,
  };
}

function fakeDb() {
  const stored: ReaderStory[] = [];
  const db = {
    setDoc: vi.fn(async (_def: unknown, doc: ReaderStory) => {
      if (stored.some((s) => s._id === doc._id)) return false;
      stored.push(doc);
      return true;
    }),
  } as unknown as ReaderDb;
  return { db, stored };
}

describe('newsletter catalog', () => {
  it('gives every newsletter an address and routes each one', () => {
    expect(inboundEmailAddresses.length).toBeGreaterThan(0);
    for (const a of inboundEmailAddresses) {
      const site = newsletterSite(a);
      expect(site?.feedUrl).toBe(`mailto:${a}@news.ugly.bot`);
      expect(site?.groupIds.length).toBeGreaterThan(0);
    }
    expect(newsletterSite('nobody')).toBeNull();
    expect(catalog.siteById.get('morning-brew')?.email).toBe('morning-brew');
  });
});

describe('issueItem', () => {
  const site = newsletterSite('morning-brew')!;

  it('links the web version, takes the wide picture and the email date', () => {
    const item = issueItem(site, mail(), NOW);
    expect(item).toMatchObject({
      guid: 'issue-1@morningbrew.com',
      url: 'https://www.morningbrew.com/daily/issues/1',
      title: 'Markets slide as rates rise',
      author: 'Morning Brew',
      publishedAt: NOW - 3_600_000,
      imageUrl: 'https://img.example/lead.jpg',
    });
  });

  it('without a web version, links the site with the issue, unique per issue', () => {
    const a = issueItem(site, mail({ html: '<p>Hi</p>' }), NOW);
    const b = issueItem(
      site,
      mail({ html: '<p>Hi</p>', messageId: 'issue-2@morningbrew.com' }),
      NOW,
    );
    expect(a.url).toMatch(/^https:\/\/www\.morningbrew\.com\/daily\?issue=/);
    expect(a.url).not.toBe(b.url);
    expect(a.imageUrl).toBeNull();
  });

  it('turns a text-only email into paragraphs, and clamps a future date', () => {
    const item = issueItem(
      site,
      mail({ html: null, text: 'One <b>\n\nTwo', date: NOW + 60_000 }),
      NOW,
    );
    expect(item.html).toBe('<p>One &lt;b&gt;</p>\n<p>Two</p>');
    expect(item.publishedAt).toBe(NOW);
  });
});

describe('helpers', () => {
  it('finds web versions by their link text only', () => {
    expect(
      webVersionUrl('<a href="https://x.example/a">Read it online</a>'),
    ).toBe('https://x.example/a');
    expect(
      webVersionUrl('<a href="https://x.example/b">Unsubscribe</a>'),
    ).toBeNull();
  });

  it('skips logos and pixels', () => {
    expect(
      issuePicture('<img src="https://x.example/p.gif" width="1" height="1">'),
    ).toBeNull();
    expect(issuePicture('<img src="https://x.example/p.jpg">')).toBeNull();
  });

  it('tells sign-up mail from issues', () => {
    expect(isSignUpMail({ subject: 'Please confirm your subscription' })).toBe(
      true,
    );
    expect(isSignUpMail({ subject: 'Welcome to Morning Brew!' })).toBe(true);
    expect(isSignUpMail({ subject: 'Markets slide as rates rise' })).toBe(
      false,
    );
  });
});

describe('receiveNewsletter', () => {
  it('files an issue once, as a story of its site', async () => {
    const { db, stored } = fakeDb();
    const forward = vi.fn();
    const deps = { db, now: NOW, forward };
    const r1 = await receiveNewsletter(deps, mail());
    const r2 = await receiveNewsletter(deps, mail());
    expect(r1).toMatchObject({
      kind: 'story',
      siteId: 'morning-brew',
      saved: true,
    });
    expect(r2).toMatchObject({ kind: 'story', saved: false });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      siteId: 'morning-brew',
      title: 'Markets slide as rates rise',
      imageState: 'todo',
      firstSeenAt: NOW,
    });
    expect(stored[0]!.feedHtml).toContain('Good morning');
    expect(forward).not.toHaveBeenCalled();
  });

  it('forwards sign-up mail instead of filing it', async () => {
    const { db, stored } = fakeDb();
    const forward = vi.fn(async () => {});
    const r = await receiveNewsletter(
      { db, now: NOW, forward },
      mail({ subject: 'Confirm your email' }),
    );
    expect(r).toEqual({ kind: 'sign-up', siteId: 'morning-brew' });
    expect(forward).toHaveBeenCalledOnce();
    expect(stored).toHaveLength(0);
  });

  it('drops mail to an address that is not a newsletter', async () => {
    const { db, stored } = fakeDb();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await receiveNewsletter(
      { db, now: NOW, forward: vi.fn() },
      mail({ to: 'x@news.ugly.bot', localPart: 'x' }),
    );
    expect(r).toEqual({ kind: 'unknown-address' });
    expect(stored).toHaveLength(0);
    warn.mockRestore();
  });
});
