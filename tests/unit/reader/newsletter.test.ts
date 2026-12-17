import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceivedEmail } from 'ugly-app/server/adapter/workers';
import { catalog, type CatalogSite } from '../../../shared/reader/catalog';
import { inboundEmailAddresses } from '../../../shared/inboundEmail';
import type {
  ReaderNewsletter,
  ReaderStory,
} from '../../../shared/reader/types';
import type { ReaderDb } from '../../../server/reader/db';
import {
  confirmLink,
  ensureNewsletters,
  isListMail,
  isSignUpMail,
  isWelcomeMail,
  issueItem,
  issuePicture,
  newsletterIdOf,
  newsletterKey,
  newsletterName,
  newsletterSiteUrl,
  openConfirmLink,
  receiveNewsletter,
  resetNewsletterRegistry,
  webVersionUrl,
} from '../../../server/reader/newsletter';

const NOW = Date.UTC(2026, 11, 17, 12);

function mail(over: Partial<ReceivedEmail> = {}): ReceivedEmail {
  return {
    to: 'inbox@news.ugly.bot',
    localPart: 'inbox',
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
    headers: {
      'list-unsubscribe': '<https://www.morningbrew.com/unsub>',
    },
    rawSize: 1000,
    ...over,
  };
}

function fakeDb(newsletters: ReaderNewsletter[] = []) {
  const stored: ReaderStory[] = [];
  const made: ReaderNewsletter[] = [...newsletters];
  const db = {
    setDoc: vi.fn(
      async (def: { name?: string }, doc: ReaderStory | ReaderNewsletter) => {
        const list: { _id: string }[] =
          'key' in doc ? made : (stored as { _id: string }[]);
        void def;
        if (list.some((s) => s._id === doc._id)) return false;
        list.push(doc);
        return true;
      },
    ),
    getDoc: vi.fn(
      async (_def: unknown, id: string) =>
        made.find((n) => n._id === id) ?? null,
    ),
    getDocs: vi.fn(async () => [...made]),
  } as unknown as ReaderDb;
  return { db, stored, made };
}

function deps(db: ReaderDb, over: Record<string, unknown> = {}) {
  return {
    db,
    now: NOW,
    confirm: vi.fn(async () => ({ ok: true, detail: 'HTTP 200 from x' })),
    forward: vi.fn(async () => {}),
    // The model: two stories, the first with the email's link and picture.
    read: vi.fn(async (_system: string, _user: string) =>
      JSON.stringify(NEWS_ANSWER),
    ),
    ...over,
  };
}

const NEWS_ANSWER = {
  kind: 'news',
  stories: [
    {
      title: 'Markets slide as rates rise',
      text: 'Stocks fell on Tuesday.\n\nBonds rallied.',
      link: 'L1',
      image: 'I1',
    },
    {
      title: 'Oil steady',
      text: 'Crude held at $80.',
      link: null,
      image: null,
    },
  ],
};

/** A newsletter site, as the registry makes it. */
const SITE: CatalogSite = {
  id: 'n_test',
  name: 'Morning Brew',
  feedUrl: 'mailto:inbox@news.ugly.bot?site=n_test',
  siteUrl: 'https://morningbrew.com/',
  groupIds: ['newsletters'],
  comic: false,
  email: 'inbox',
};

describe('the inbox', () => {
  it('is one address', () => {
    expect(inboundEmailAddresses).toEqual(['inbox']);
  });
});

describe('who sent it', () => {
  it('keys by List-Id, else by From address', () => {
    expect(newsletterKey(mail())).toBe('from:crew@morningbrew.com');
    expect(
      newsletterKey(
        mail({
          headers: { 'list-id': 'Morning Brew <daily.morningbrew.com>' },
        }),
      ),
    ).toBe('list:daily.morningbrew.com');
    expect(newsletterIdOf('list:a')).toMatch(/^n_[0-9a-f]{16}$/);
  });

  it('names it from the From name, the List-Id, or the domain', () => {
    expect(newsletterName(mail())).toBe('Morning Brew');
    expect(
      newsletterName(
        mail({
          fromName: null,
          headers: { 'list-id': '"The Daily" <daily.example.com>' },
        }),
      ),
    ).toBe('The Daily');
    expect(newsletterName(mail({ fromName: null }))).toBe('morningbrew.com');
  });

  it('finds the web site, less a mail subdomain', () => {
    expect(newsletterSiteUrl(mail({ from: 'a@mail.tldr.tech' }))).toBe(
      'https://tldr.tech/',
    );
    expect(newsletterSiteUrl(mail({ from: 'a@axios.com' }))).toBe(
      'https://axios.com/',
    );
    expect(
      newsletterSiteUrl(
        mail({
          from: 'heathercoxrichardson@substack.com',
          headers: {
            'list-id': 'Letters <heathercoxrichardson.substack.com>',
          },
        }),
      ),
    ).toBe('https://heathercoxrichardson.substack.com/');
  });

  it('knows list mail from a person', () => {
    expect(isListMail(mail())).toBe(true);
    expect(isListMail(mail({ headers: {} }))).toBe(false);
  });
});

describe('confirmLink', () => {
  it('finds the confirm link by its text, skipping unsubscribe', () => {
    expect(
      confirmLink({
        html:
          '<a href="https://x.example/unsub">Unsubscribe</a>' +
          '<a href="https://x.example/c?t=1">Yes, subscribe me</a>',
        text: null,
      }),
    ).toBe('https://x.example/c?t=1');
    expect(
      confirmLink({
        html: '<a href="https://x.example/c">Confirm my email</a>',
        text: null,
      }),
    ).toBe('https://x.example/c');
  });

  it('falls back to the address, then to plain text', () => {
    expect(
      confirmLink({
        html: '<a href="https://x.example/confirm?t=2">Click here</a>',
        text: null,
      }),
    ).toBe('https://x.example/confirm?t=2');
    expect(
      confirmLink({
        html: null,
        text: 'Open https://x.example/verify/abc to finish.',
      }),
    ).toBe('https://x.example/verify/abc');
    expect(
      confirmLink({
        html: '<a href="http://x.example/confirm">Confirm</a>',
        text: null,
      }),
    ).toBeNull();
    expect(confirmLink({ html: '<p>Welcome!</p>', text: null })).toBeNull();
  });

  it('opens the link and reports the status', async () => {
    const fetcher = vi.fn(async (url: string) => ({
      status: 200,
      url: `${url}/done`,
      headers: new Headers(),
      bytes: new Uint8Array(),
    }));
    await expect(
      openConfirmLink('https://x.example/c', fetcher),
    ).resolves.toEqual({ ok: true, detail: 'HTTP 200 from x.example' });
    fetcher.mockResolvedValueOnce({
      status: 404,
      url: 'https://x.example/c',
      headers: new Headers(),
      bytes: new Uint8Array(),
    });
    await expect(
      openConfirmLink('https://x.example/c', fetcher),
    ).resolves.toMatchObject({ ok: false });
  });
});

describe('issueItem', () => {
  const site = SITE;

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
    expect(a.url).toMatch(/^https:\/\/morningbrew\.com\/\?issue=/);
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
    expect(isSignUpMail({ subject: 'Welcome to Morning Brew!' })).toBe(false);
    expect(isWelcomeMail({ subject: 'Welcome to Morning Brew!' })).toBe(true);
    expect(
      isWelcomeMail({ subject: 'Your free resources (and a 60-second setup)' }),
    ).toBe(true);
    expect(isWelcomeMail({ subject: 'Markets slide as rates rise' })).toBe(
      false,
    );
    expect(isSignUpMail({ subject: 'Markets slide as rates rise' })).toBe(
      false,
    );
  });
});

describe('receiveNewsletter', () => {
  beforeEach(() => {
    resetNewsletterRegistry();
  });

  it('makes a site for a new sender and files each story once', async () => {
    const { db, stored, made } = fakeDb();
    const d = deps(db);
    const r1 = await receiveNewsletter(d, mail());
    const r2 = await receiveNewsletter(d, mail());
    const id = newsletterIdOf('from:crew@morningbrew.com');
    expect(r1).toMatchObject({ kind: 'stories', siteId: id, saved: 2 });
    expect(r2).toMatchObject({ kind: 'stories', siteId: id, saved: 0 });
    // The model saw the email as text, links and pictures by id.
    const prompt = d.read.mock.calls[0]![1];
    expect(prompt).toContain('Subject: Markets slide as rates rise');
    expect(prompt).toContain('[View in browser](L1)');
    expect(prompt).toContain('[image I1]');
    expect(prompt).not.toContain('logo.png');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      _id: id,
      name: 'Morning Brew',
      siteUrl: 'https://morningbrew.com/',
    });
    expect(catalog.siteById.get(id)?.groupIds).toEqual(['newsletters']);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      siteId: id,
      title: 'Markets slide as rates rise',
      url: 'https://www.morningbrew.com/daily/issues/1',
      imageSrc: 'https://img.example/lead.jpg',
      imageState: 'todo',
      firstSeenAt: NOW,
    });
    expect(stored[0]!.feedHtml).toContain('<p>Stocks fell on Tuesday.</p>');
    expect(stored[0]!.feedHtml).toContain('Read the whole Morning Brew issue');
    expect(stored[1]).toMatchObject({ title: 'Oil steady', imageSrc: null });
    expect(stored[1]!.feedHtml).toContain('Crude held at $80.');
    expect(d.forward).not.toHaveBeenCalled();
  });

  it('skips welcome and promotional mail the model says is not news', async () => {
    const { db, stored, made } = fakeDb();
    const d = deps(db, {
      read: vi.fn(async () => '```json\n{"kind":"other","stories":[]}\n```'),
    });
    const r = await receiveNewsletter(
      d,
      mail({ subject: 'Your free resources (and a 60-second setup)' }),
    );
    expect(r).toEqual({ kind: 'skipped', reason: 'not news' });
    expect(stored).toHaveLength(0);
    expect(made).toHaveLength(0);
    expect(d.forward).not.toHaveBeenCalled();
  });

  it('confirms when the model says it is a sign-up', async () => {
    const { db } = fakeDb();
    const d = deps(db, {
      read: vi.fn(async () => '{"kind":"sign-up","stories":[]}'),
    });
    const r = await receiveNewsletter(
      d,
      mail({
        subject: 'One more step',
        html: '<a href="https://x.example/yes">Yes, sign me up</a>',
      }),
    );
    expect(r).toMatchObject({ kind: 'sign-up', confirmed: true });
    expect(d.confirm).toHaveBeenCalledWith('https://x.example/yes');
  });

  it('without the model, files the whole issue but never a welcome', async () => {
    const { db, stored } = fakeDb();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = deps(db, { read: vi.fn(async () => 'Sorry, I cannot help.') });
    const welcome = await receiveNewsletter(
      d,
      mail({ subject: 'Welcome to Morning Brew!' }),
    );
    expect(welcome).toMatchObject({ kind: 'skipped' });
    const issue = await receiveNewsletter(d, mail());
    expect(issue).toMatchObject({ kind: 'stories', saved: 1 });
    expect(stored[0]!.feedHtml).toContain('Good morning');
    error.mockRestore();
  });

  it('loads stored newsletters into the catalog', async () => {
    const { db } = fakeDb([
      {
        _id: 'n_stored',
        key: 'from:a@b.example',
        name: 'Stored Weekly',
        siteUrl: 'https://b.example/',
        from: 'a@b.example',
        createdAt: NOW,
        version: 1,
        created: new Date(NOW),
        updated: new Date(NOW),
      } as unknown as ReaderNewsletter,
    ]);
    await ensureNewsletters(db, NOW);
    expect(catalog.siteById.get('n_stored')?.name).toBe('Stored Weekly');
  });

  it('confirms sign-up mail and tells the owner', async () => {
    const { db, stored, made } = fakeDb();
    const d = deps(db);
    const r = await receiveNewsletter(
      d,
      mail({
        subject: 'Confirm your email',
        html: '<a href="https://x.example/confirm?t=9">Confirm</a>',
      }),
    );
    expect(r).toMatchObject({ kind: 'sign-up', confirmed: true });
    expect(d.confirm).toHaveBeenCalledWith('https://x.example/confirm?t=9');
    expect(d.forward).toHaveBeenCalledOnce();
    expect(d.forward.mock.calls[0]![0]).toMatch(/^Confirmed automatically/);
    expect(stored).toHaveLength(0);
    expect(made).toHaveLength(0);
  });

  it('forwards sign-up mail it could not confirm', async () => {
    const { db } = fakeDb();
    const d = deps(db, {
      confirm: vi.fn(async () => {
        throw new Error('refused');
      }),
    });
    const noLink = await receiveNewsletter(
      d,
      mail({ subject: 'Please confirm', html: '<p>Hi</p>' }),
    );
    expect(noLink).toMatchObject({ kind: 'sign-up', confirmed: false });
    expect(d.forward.mock.calls[0]![0]).toMatch(/no confirm link found/);
    const failed = await receiveNewsletter(
      d,
      mail({
        subject: 'Please verify',
        html: '<a href="https://x.example/verify">Verify</a>',
      }),
    );
    expect(failed).toMatchObject({ kind: 'sign-up', confirmed: false });
    expect(d.forward.mock.calls[1]![0]).toMatch(/refused/);
  });

  it('forwards mail from a person instead of making a site', async () => {
    const { db, stored, made } = fakeDb();
    const d = deps(db);
    const r = await receiveNewsletter(d, mail({ headers: {} }));
    expect(r).toEqual({ kind: 'not-a-newsletter' });
    expect(d.forward).toHaveBeenCalledOnce();
    expect(stored).toHaveLength(0);
    expect(made).toHaveLength(0);
  });

  it('drops mail to any other address', async () => {
    const { db, stored } = fakeDb();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await receiveNewsletter(
      deps(db),
      mail({ to: 'x@news.ugly.bot', localPart: 'x' }),
    );
    expect(r).toEqual({ kind: 'unknown-address' });
    expect(stored).toHaveLength(0);
    warn.mockRestore();
  });
});
