// Groups and sites, first sign-in, adding a site by address, and settings.
// Stories come from the test-only seed script; the account is a testAccount()
// bot of its own. "Add a site" reaches a fixture server on 127.0.0.1, which the
// dev server allows only with READER_ALLOW_LOOPBACK=1 (playwright.config.ts).
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db READER_ALLOW_LOOPBACK=1 PORT=4391 pnpm run dev
//   PORT=4391 pnpm exec playwright test reader-groups
import { mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  authenticateAs,
  expectClean,
  inspectWindow,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import { seed } from './support/reader-setup';

const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
};
const COMPUTER = { viewport: { width: 1440, height: 900 } };
/** An iPhone's notch and home indicator, as the safe-area variables report them. */
const INSETS = { top: 47, bottom: 34 };
const GROUP_COUNT = 63;

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'the reader specs run on Chromium',
);

let account: TestAccount;

// ─── A fixture site: a page that links its feed, and a page with no feed ────
let site: Server | undefined;
let siteBase = '';
const POSTS = ['Fixture post three', 'Fixture post two', 'Fixture post one'];

function rss(): string {
  const now = Date.now();
  const items = POSTS.map(
    (t, i) =>
      `<item><title>${t}</title><link>${siteBase}/blog/${i}</link><guid>fixture-${i}</guid>` +
      `<pubDate>${new Date(now - (i + 1) * 3_600_000).toUTCString()}</pubDate>` +
      `<description>Text of ${t}.</description></item>`,
  ).join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture Blog</title><link>${siteBase}/blog</link>${items}</channel></rss>`;
}

test.beforeAll(async () => {
  account = await testAccount('reader-e2e-groups', {
    name: 'Reader e2e groups',
  });
  site = createServer((req, res) => {
    if (req.url === '/blog') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><head><title>Fixture Blog</title>' +
          '<link rel="alternate" type="application/rss+xml" href="/blog/feed.xml">' +
          '</head><body>Hello</body></html>',
      );
    } else if (req.url === '/blog/feed.xml') {
      res.writeHead(200, { 'content-type': 'application/rss+xml' });
      res.end(rss());
    } else if (req.url === '/plain') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Plain</title></head></html>');
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  const server = site;
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  siteBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  // Not started when the file is skipped (other browsers).
  if (!siteBase) return;
  await new Promise<void>((resolve) => {
    site?.close(() => {
      resolve();
    });
  });
});

// ─── helpers ──────────────────────────────────────────────────────────────
interface Opened {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

async function open(
  browser: Browser,
  size: 'phone' | 'computer',
  { signedIn = true } = {},
): Promise<Opened> {
  const context = await browser.newContext(size === 'phone' ? PHONE : COMPUTER);
  if (size === 'phone')
    await context.addInitScript((i) => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = `:root{--safe-area-inset-top:${i.top}px !important;--safe-area-inset-bottom:${i.bottom}px !important}`;
        document.head.appendChild(style);
      });
    }, INSETS);
  const page = await context.newPage();
  if (signedIn) await authenticateAs(page, account);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}

/** POST /api/<name> as the test account; the answer, unwrapped. */
async function api(
  page: Page,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const res = await page.request.post(`/api/${name}`, {
    headers: { Authorization: `Bearer ${account.token}` },
    data: { input },
  });
  expect(res.ok(), `${name} answered ${res.status()}`).toBe(true);
  const body: unknown = await res.json();
  return body && typeof body === 'object' && 'result' in body
    ? body.result
    : body;
}

interface PrefsBody {
  prefs: {
    groups: string[];
    siteOff: string[];
    mySites: string[];
    onboarded: boolean;
  };
}

async function prefs(page: Page): Promise<PrefsBody['prefs']> {
  return ((await api(page, 'readerPrefsGet', {})) as PrefsBody).prefs;
}

async function onboard(page: Page): Promise<void> {
  await api(page, 'readerPrefsSet', { ops: [{ op: 'onboarded' }] });
}

const shotsDir = process.env['READER_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: `${shotsDir}/${name}.png` });
}

/**
 * expectClean, with one thing judged here instead: the safe-area scan counts a
 * control clipped by a scroll area as "under the home indicator" whatever the
 * clipping. So every control it names must be scrollable, and the scroll area
 * itself must end above the bottom inset and start below the top one.
 */
async function expectCleanPage(page: Page, scrollId: string): Promise<void> {
  const picker = await page.locator('[data-id="groups-picker"]').isVisible();
  await expectClean(page, {
    allowSafeAreaViolations: true,
    allowOverlaps: picker,
  });
  const report = await inspectWindow(page, async () => {});
  // The modal intentionally covers the pager slide behind it.
  if (picker) {
    const internal = await page.evaluate((pairs) => {
      const dialog = document.querySelector('[data-id="groups-picker"]');
      const inside = (selector: string) =>
        dialog?.matches(selector) || !!dialog?.querySelector(selector);
      return pairs.filter(
        ({ a, b }) => inside(a.selector) === inside(b.selector),
      );
    }, report.overlaps);
    expect(internal).toEqual([]);
  }
  for (const v of report.safeAreaViolations)
    expect(v.reachable, `${v.selector} is stuck under the inset`).toBe(true);
  const box = await page.evaluate((id) => {
    const el = document.querySelector(`[data-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(document.documentElement);
    return {
      top: r.top,
      bottom: r.bottom,
      insetTop: parseFloat(cs.getPropertyValue('--safe-area-inset-top')) || 0,
      insetBottom:
        parseFloat(cs.getPropertyValue('--safe-area-inset-bottom')) || 0,
      vh: window.innerHeight,
    };
  }, scrollId);
  expect(box).not.toBeNull();
  expect(box!.top).toBeGreaterThanOrEqual(box!.insetTop);
  expect(box!.bottom).toBeLessThanOrEqual(box!.vh - box!.insetBottom);
}

const follow = (page: Page, groupId: string) =>
  page.locator(`[data-id="follow-${groupId}"]`);
const siteIn = (page: Page, groupId: string, siteId: string) =>
  page.locator(`[data-id="site-${groupId}-${siteId}"]`);

// ─── tests ────────────────────────────────────────────────────────────────
test('first sign-in shows the picker with nothing selected', async ({
  browser,
}) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'phone');
  await page.goto('/');
  const picker = page.getByRole('dialog', { name: 'Pick your groups' });
  await expect(picker).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('[data-reader-pager]')).toBeVisible();
  await expect(page.locator('[data-id^="follow-"]')).toHaveCount(GROUP_COUNT);
  await expect(
    page.locator('[data-id^="follow-"][aria-pressed="true"]'),
  ).toHaveCount(0);
  await expect(
    page.locator('[data-id^="site-"][aria-pressed="true"]'),
  ).toHaveCount(0);
  await expect(page.locator('[data-id="groups-summary"]')).toContainText(
    `Following 0 of ${GROUP_COUNT} groups`,
  );
  await expect(page.locator('[data-id="groups-summary"]')).toContainText(
    'then tap any site',
  );

  await expect(page.locator('[data-id="groups-back-home"]')).toHaveCount(0);
  const start = page.locator('[data-id="groups-start-reading"]');
  await expect(start).toBeVisible();
  await expectCleanPage(page, 'groups-scroll');
  await shot(page, 'first-sign-in-phone');

  await start.click();
  await expect(picker).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('[data-reader-pager]')).toBeVisible();
  expect((await prefs(page)).onboarded).toBe(true);

  // Onboarded now: home stays home, and the groups page offers a way back.
  await page.reload();
  await expect(page.locator('[data-reader-pager]')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(picker).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/groups');
  await expect(page.locator('[data-id="groups-back-home"]')).toBeVisible();
  await expect(page.locator('[data-id="groups-start-reading"]')).toHaveCount(0);
  await expectCleanPage(page, 'groups-scroll');
  await shot(page, 'groups-phone');
  expect(errors).toEqual([]);
  await context.close();
});

test('first sign-in refreshes the desktop feed after choosing groups', async ({
  browser,
}) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer');
  await page.goto('/');
  const picker = page.getByRole('dialog', { name: 'Pick your groups' });
  await expect(picker).toBeVisible();
  await expect(page.locator('[data-reader-desktop]')).toBeVisible();
  await shot(page, 'first-sign-in-desktop');
  await follow(page, 'comics').click();
  await expect(follow(page, 'comics')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('[data-id="open-story-e2e_04"]')).toBeAttached();
  expect((await prefs(page)).groups).toEqual(['comics']);
  expect(errors).toEqual([]);
  await context.close();
});

test('subscribing to Comics shows xkcd stories', async ({ browser }) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer');
  await onboard(page);
  await page.goto('/groups');
  await follow(page, 'comics').click();
  await expect(follow(page, 'comics')).toHaveAttribute('aria-pressed', 'true');
  await expect(siteIn(page, 'comics', 'xkcd')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(async () => (await prefs(page)).groups).toEqual(['comics']);
  // Judge and show the page from its top.
  await page.locator('[data-id="groups-scroll"]').evaluate((root) => {
    for (const el of Array.from(root.children))
      if (getComputedStyle(el).overflowY === 'auto') el.scrollTop = 0;
  });
  await expect(page.locator('h1')).toBeInViewport();
  await expectCleanPage(page, 'groups-scroll');
  await shot(page, 'groups-computer');

  await page.locator('[data-id="groups-back-home"]').click();
  await expect(page).toHaveURL(/\/$/);
  // xkcd's seed comics are there; a Top news story is not.
  await expect(page.locator('[data-id="open-story-e2e_04"]')).toBeAttached();
  await expect(page.locator('[data-id="open-story-e2e_01"]')).toHaveCount(0);
  // The whole list (the computer mounts only nearby pages): comics only.
  const body = (await api(page, 'readerStories', {
    filter: 'unread',
    groupIds: [],
  })) as { stories?: { id: string; siteId: string }[] };
  const list = body.stories ?? [];
  // Which stories, not their order: the list is ranked by default.
  expect(list.map((s) => s.id).sort()).toEqual(['e2e_04', 'e2e_07', 'e2e_11']);
  expect(new Set(list.map((s) => s.siteId))).toEqual(new Set(['xkcd', 'smbc']));
  expect(errors).toEqual([]);
  await context.close();
});

test('a site turned off stays off after resubscribing', async ({ browser }) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer');
  await onboard(page);
  await page.goto('/groups');
  await follow(page, 'comics').click();
  const xkcd = siteIn(page, 'comics', 'xkcd');
  await expect(xkcd).toHaveAttribute('aria-pressed', 'true');
  await xkcd.click();
  await expect(xkcd).toHaveAttribute('aria-pressed', 'false');
  await expect(xkcd).toHaveCSS('text-decoration-line', 'line-through');

  await follow(page, 'comics').click();
  await expect(follow(page, 'comics')).toHaveAttribute('aria-pressed', 'false');
  // Off belongs to the site: still struck through in a group not followed,
  // while its neighbours there are plain.
  await expect(xkcd).toHaveCSS('text-decoration-line', 'line-through');
  await expect(siteIn(page, 'comics', 'smbc')).toHaveCSS(
    'text-decoration-line',
    'none',
  );
  await follow(page, 'comics').click();
  await expect(follow(page, 'comics')).toHaveAttribute('aria-pressed', 'true');
  await expect(xkcd).toHaveAttribute('aria-pressed', 'false');
  await expect(siteIn(page, 'comics', 'smbc')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await expect
    .poll(async () => {
      const p = await prefs(page);
      return { groups: p.groups, siteOff: p.siteOff };
    })
    .toEqual({ groups: ['comics'], siteOff: ['xkcd'] });
  await page.reload();
  await expect(siteIn(page, 'comics', 'xkcd')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(errors).toEqual([]);
  await context.close();
});

// Feedback 2026-12-15: a way to opt out of a source from the story itself.
test("a story's site name opens a popup that turns the site off and on", async ({
  browser,
}) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer');
  await onboard(page);
  await api(page, 'readerPrefsSet', {
    ops: [{ op: 'subscribe', groupId: 'comics' }],
  });
  await page.goto('/');
  await page.keyboard.press('ArrowDown');
  await page.locator('[data-id="open-story-e2e_04"]').click();
  const name = page.locator('[data-id="site-name-e2e_04"]');
  await expect(name).toHaveText('xkcd');
  await name.click();
  const toggle = page.locator('[data-id="site-popup-toggle"]');
  await expect(toggle).toHaveText('Stop showing xkcd');
  await toggle.click();
  await expect(toggle).toHaveText('Show xkcd again');
  await expect.poll(async () => (await prefs(page)).siteOff).toEqual(['xkcd']);
  await expect(page.locator('[data-id="site-popup"]')).toContainText(
    'Stories from xkcd will not show up anymore',
  );
  // Feedback 2026-12-16: the site's other stories leave the open list at once;
  // the story open in the reader view stays.
  await expect(page.locator('[data-id="open-story-e2e_11"]')).toHaveCount(0);
  await expect(page.locator('[data-id="open-story-e2e_04"]')).toHaveCount(1);
  await toggle.click();
  await expect(toggle).toHaveText('Stop showing xkcd');
  await expect.poll(async () => (await prefs(page)).siteOff).toEqual([]);
  await page.locator('[data-id="site-popup-groups"]').click();
  await expect(page).toHaveURL(/\/groups$/);
  expect(errors).toEqual([]);
  await context.close();
});

test('adding a site by its page address previews and adds it', async ({
  browser,
}) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer');
  await onboard(page);
  await page.goto('/groups');
  const address = page.locator('[data-id="add-site-address"] input');
  const check = page.locator('[data-id="add-site-check"]');
  const message = page.locator('[data-id="add-site-message"]');

  // An address with no feed says so plainly.
  await address.fill(`${siteBase}/plain`);
  await check.click();
  await expect(message).toContainText('No feed found at that address.');

  await address.fill(`${siteBase}/blog`);
  await check.click();
  const preview = page.locator('[data-id="add-site-preview"]');
  await expect(preview).toContainText('Fixture Blog');
  for (const t of POSTS) await expect(preview).toContainText(t);
  // The check stores nothing.
  expect((await prefs(page)).mySites).toEqual([]);
  await preview.scrollIntoViewIfNeeded();
  await shot(page, 'add-site-preview');

  await page.locator('[data-id="add-site-confirm"]').click();
  await expect(message).toHaveText('Added Fixture Blog to My sites.');
  await expect(preview).toHaveCount(0);
  await expect.poll(async () => (await prefs(page)).mySites).toHaveLength(1);
  const [id] = (await prefs(page)).mySites;
  const mine = siteIn(page, 'my-sites', id!);
  await expect(mine).toHaveText('Fixture Blog');
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
  await context.close();
});

test('settings lists my sites, saved stories and a failing site', async ({
  browser,
}) => {
  seed(account, 'xkcd');
  const { context, page, errors } = await open(browser, 'phone');
  await api(page, 'readerPrefsSet', {
    ops: [{ op: 'subscribe', groupId: 'comics' }, { op: 'onboarded' }],
  });
  await api(page, 'readerSiteAdd', {
    address: `${siteBase}/blog`,
    confirm: true,
  });
  await api(page, 'readerSave', { storyId: 'e2e_04', saved: true });

  await page.goto('/settings');
  await expect(page.locator('[data-id="failing-xkcd"]')).toContainText(
    'xkcd has not loaded for over a week. Its last post was on',
  );
  const [id] = (await prefs(page)).mySites;
  const row = page.locator(`[data-id="my-site-${id!}"]`);
  await expect(row).toContainText('Fixture Blog');
  await expect(page.locator('[data-id="saved-story-e2e_04"]')).toContainText(
    'Standards',
  );
  await expectCleanPage(page, 'settings-scroll');
  await shot(page, 'settings-phone');

  // Turn the site off, then remove it.
  await page.locator(`[data-id="my-site-toggle-${id!}"]`).click();
  await expect(row).toContainText('Turned off.');
  await expect.poll(async () => (await prefs(page)).siteOff).toContain(id!);
  await page.locator(`[data-id="my-site-remove-${id!}"]`).click();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => (await prefs(page)).mySites).toEqual([]);

  // A saved story opens in the reader view.
  await page.locator('[data-id="saved-story-e2e_04"]').click();
  const dialog = page.getByRole('dialog', { name: 'Story' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Standards');
  await page.locator('[data-id="reader-close"]').click();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});

test('a signed-out visitor opens groups from the menu', async ({ browser }) => {
  seed(account);
  const { context, page, errors } = await open(browser, 'computer', {
    signedIn: false,
  });
  await page.goto('/');
  await expect(page.locator('[data-reader-landing]')).toBeVisible();
  // The computer landing links there too.
  await expect(page.locator('[data-id="landing-open-groups"]')).toBeVisible();
  await expect(page.locator('[data-id="landing-open-settings"]')).toHaveCount(
    0,
  );
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowDown');
  const menuButton = page.locator('[data-id^="open-menu-"]:visible').first();
  await expect(menuButton).toBeVisible();
  await menuButton.click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-id="open-settings"]')).toHaveCount(0);
  await menu.locator('[data-id="open-groups"]').click();

  await expect(page).toHaveURL(/\/groups$/);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-id="groups-sign-in"]')).toBeVisible();
  await expect(page.locator('[data-id="groups-back-home"]')).toBeVisible();
  await expect(page.locator('[data-id="groups-summary"]')).toContainText(
    'then click any site',
  );
  await expect(page.locator('[data-id^="follow-"]')).toHaveCount(GROUP_COUNT);
  expect(errors).toEqual([]);
  await context.close();
});
