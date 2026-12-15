// The phone reader: landing page, pages of up to three stories swiped up and
// down, the reader view, read marks, menu popup and picture fallbacks, at
// 390×844 with touch. Stories come from the test-only
// seed script (direct writes to the local e2e SQLite file); the account is a
// testAccount() bot, never the owner's login.
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db PORT=4391 pnpm run dev
//   PORT=4391 UGLY_SQLITE_PATH=local/e2e.db pnpm exec playwright test reader-phone
import { mkdirSync } from 'node:fs';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  authenticateAs,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import { measure as measureAction } from './support/measure';
import { SEED_STORIES } from './support/reader-fixture';
import { seed, subscribe } from './support/reader-setup';

// Controls are tapped, not clicked, as on a phone. (A synthetic mouse click on
// a touch-emulated page costs Chromium one ~55 ms frame, which the long-task
// check would charge to the page.)
const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
};

const title = (id: string): string => {
  const s = SEED_STORIES.find((x) => x.id === id);
  if (!s) throw new Error(`no seed story ${id}`);
  return s.title;
};

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'phone touch swipes use the Chrome DevTools protocol',
);

let account: TestAccount;

test.beforeAll(async () => {
  account = await testAccount('reader-e2e', { name: 'Reader e2e' });
});

interface Phone {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

/** An iPhone's notch and home indicator, as the safe-area variables report them. */
const INSETS = { top: 47, bottom: 34 };

async function openPhone(
  browser: Browser,
  { signedIn = true, insets = true } = {},
): Promise<Phone> {
  const context = await browser.newContext(PHONE);
  if (insets)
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
  watchErrors(page, errors);
  return { context, page, errors };
}

function watchErrors(page: Page, errors: string[]): void {
  page.on('pageerror', (e) => errors.push(e.message));
}

async function reopen(phone: Phone): Promise<void> {
  await phone.page.close();
  phone.page = await phone.context.newPage();
  watchErrors(phone.page, phone.errors);
  await phone.page.goto('/');
}

const pager = (page: Page) => page.locator('[data-reader-pager]');

async function expectAt(page: Page, index: number): Promise<void> {
  await expect(pager(page)).toHaveAttribute('data-reader-index', String(index));
  await expect(page.locator('[data-pager-index]')).toHaveAttribute(
    'data-pager-index',
    String(index),
  );
}

/** A finger drag down the middle of the screen; `up` moves to the next page. */
async function swipe(page: Page, dir: 'up' | 'down'): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const x = 195;
  const [from, to] = dir === 'up' ? [700, 160] : [160, 700];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y: from }],
  });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: from + ((to - from) * i) / steps }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await cdp.detach();
}

async function swipeTo(page: Page, dir: 'up' | 'down', index: number) {
  await swipe(page, dir);
  await expectAt(page, index);
}

/** The ids of the stories on pager page `index`, top to bottom. */
async function pageIds(page: Page, index: number): Promise<string[]> {
  return page
    .locator(`[data-pager-page="${index}"] [data-id^="open-story-"]`)
    .evaluateAll((els) =>
      els.map((e) =>
        (e.getAttribute('data-id') ?? '').slice('open-story-'.length),
      ),
    );
}

/** The end page's "Back to the start", on pager page `index` only. */
const atEnd = (page: Page, index: number) =>
  page
    .locator(`[data-pager-page="${index}"] [data-id="back-to-start"]`)
    .count();

const story = (page: Page, id: string) =>
  page.locator(`[data-id="open-story-${id}"]`);

/** The reader view; the newest, as a closing one fades out for ~200 ms. */
const overlay = (page: Page) =>
  page.getByRole('dialog', { name: 'Story' }).last();

const count = (page: Page) => page.locator('[data-reader-count]').first();

const VIEW = { w: PHONE.viewport.width, h: PHONE.viewport.height };

/** One action measured with the UX inspector (see support/measure.ts). */
function measure(
  page: Page,
  action: () => Promise<void>,
  popup?: () => Locator,
): Promise<void> {
  return measureAction(page, action, {
    view: VIEW,
    insetTop: INSETS.top,
    ...(popup ? { popup } : {}),
  });
}

const control = (page: Page, index: number, name: string) =>
  page.locator(`[data-pager-page="${index}"] [data-id^="${name}-"]`);

test.beforeEach(async ({ page }) => {
  seed(account);
  await subscribe(page, account);
});

test('swipes up through pages, closes, reopens and sees only unread stories', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await expectAt(page, 0);

  // A swipe up from the landing page opens the first page.
  await measure(page, () => swipeTo(page, 'up', 1));
  const first = await pageIds(page, 1);
  // Up to three stories a page, newest first.
  expect(first[0]).toBe('e2e_01');
  expect(first.length).toBeGreaterThan(1);
  expect(first.length).toBeLessThanOrEqual(3);
  await expect(story(page, 'e2e_01')).toBeInViewport();
  await swipeTo(page, 'up', 2);
  const second = await pageIds(page, 2);
  await measure(page, () => swipeTo(page, 'up', 3));
  const third = await pageIds(page, 3);

  // The two pages swiped past are read; close and come back.
  const left = 12 - first.length - second.length;
  await reopen(phone);
  await expect(count(phone.page)).toHaveText(String(left));
  await swipeTo(phone.page, 'up', 1);
  expect((await pageIds(phone.page, 1))[0]).toBe(third[0]);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('swiping back marks nothing', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  const first = await pageIds(page, 1);
  await swipeTo(page, 'up', 2);
  // Back to the first page, then back again to the landing page.
  await measure(page, () => swipeTo(page, 'down', 1));
  await measure(page, () => swipeTo(page, 'down', 0));
  // Only the page moved forward past is read.
  const left = String(12 - first.length);
  await expect(count(page)).toHaveText(left);
  await reopen(phone);
  await expect(count(phone.page)).toHaveText(left);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('tapping a story opens it, and Next moves through the list', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  const dialog = overlay(page);
  await measure(
    page,
    async () => {
      await story(page, 'e2e_01').tap();
      await expect(dialog).toBeVisible();
    },
    () => dialog,
  );
  await expect(dialog.locator('h1')).toHaveText(title('e2e_01'));
  await expect(dialog).toContainText('NPR News Ana Ruiz, ');
  await dialog.locator('[data-id="reader-next"]').tap();
  await expect(dialog.locator('h1')).toHaveText(title('e2e_02'));
  await dialog.locator('[data-id="reader-close"]').tap();
  await expect(dialog).toBeHidden();
  await expectAt(page, 1);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('menu popup changes the filter to the first match', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  const first = await pageIds(page, 1);
  await swipeTo(page, 'up', 2);

  const menu = page.getByRole('dialog', { name: 'Menu' });
  await measure(
    page,
    async () => {
      await control(page, 2, 'open-menu').tap();
      await expect(menu).toBeVisible();
    },
    () => menu,
  );
  await expect(menu.locator('[data-reader-count]')).toHaveText(
    String(12 - first.length),
  );
  await menu.locator('[data-id="menu-group-comics"]').tap();
  await expect(menu.locator('[data-id="menu-group-comics"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await menu.locator('[data-id="keep-reading"]').tap();
  await expect(menu).toBeHidden();

  await expectAt(page, 1);
  expect((await pageIds(page, 1))[0]).toBe('e2e_04');
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

// The owner asked how stories without pictures look on the phone: as text
// cells sharing the page, never a picture box with nothing in it.
test('a story with a failed picture shows as text, and reads in full', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  // The story before it has a ready picture.
  await expect(story(page, 'e2e_01').locator('img')).toHaveCount(1);
  await expect(story(page, 'e2e_02').locator('img')).toHaveCount(0);
  await expect(story(page, 'e2e_02')).toContainText(title('e2e_02'));
  await story(page, 'e2e_02').tap();
  const dialog = overlay(page);
  await expect(dialog.locator('h1')).toHaveText(title('e2e_02'));
  // Its feed text is shown, and the original is one tap away.
  await expect(dialog).toContainText('preparing it failed');
  const original = dialog.locator('[data-id="reader-original"]');
  await expect(original).toHaveAttribute('href', 'https://example.com/e2e_02');
  await expect(original).toHaveAttribute('target', '_blank');
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('signed-out visitors see built-in groups and a sign-in prompt', async ({
  browser,
}) => {
  const phone = await openPhone(browser, { signedIn: false });
  const { page } = phone;
  await page.goto('/');
  await expect(
    page.locator('[data-id="group-top-news"]').first(),
  ).toBeVisible();
  await expect(page.locator('[data-id="sign-in"]')).toBeVisible();
  await expect(count(page)).not.toHaveText(/^\s*$/);
  // Signed out, the landing page lists every group and scrolls: a swipe up
  // scrolls it to the end, and the next one turns to the first page.
  for (let i = 0; i < 4; i++) {
    await swipe(page, 'up');
    await page.waitForTimeout(700);
    if ((await pager(page).getAttribute('data-reader-index')) === '1') break;
  }
  await expectAt(page, 1);
  await page
    .locator('[data-pager-page="1"] [data-id^="open-story-"]')
    .first()
    .tap();
  await expect(
    overlay(page).locator('[data-id^="story-sign-in-"]'),
  ).toBeVisible();
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('"Back to the start" builds a fresh unread list', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  // Read every page (Unread, all groups), then reach the end page.
  const back = page.locator('[data-id="back-to-start"]');
  for (let i = 1; i <= SEED_STORIES.length + 1; i++) {
    await swipeTo(page, 'up', i);
    // Neighbour pages are mounted too: look on the page on screen.
    if ((await atEnd(page, i)) > 0) break;
  }
  await expect(back).toBeVisible();
  await back.tap();
  await expectAt(page, 0);
  await expect(count(page)).toHaveText('0');
  // The pager animates back from the end page; a swipe during that turn is
  // ignored, as with any page turn. Wait for it to land.
  await expect
    .poll(() =>
      page.locator('[data-pager-scroller]').evaluate((el) => el.scrollTop),
    )
    .toBe(0);
  await page.waitForTimeout(200);
  // The new list has none of the stories just read.
  await swipeTo(page, 'up', 1);
  await expect(page.locator('[data-pager-page="1"]')).toContainText(
    'All caught up',
  );
  await expect(
    page.locator('[data-pager-page="1"] [data-id^="open-story-"]'),
  ).toHaveCount(0);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

// Screenshots for comparing with the mockup by eye. Off unless READER_SHOTS
// names a directory.
test('phone screenshots', async ({ browser }) => {
  const dir = process.env['READER_SHOTS'];
  test.skip(!dir, 'set READER_SHOTS to a directory to save screenshots');
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // No fake insets: the mockup has none.
  const phone = await openPhone(browser, { insets: false });
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${dir}/phone-0-landing.png` });
  const back = page.locator('[data-id="back-to-start"]');
  for (let i = 1; i <= SEED_STORIES.length; i++) {
    await swipeTo(page, 'up', i);
    // Neighbour pages are mounted too: look on the page on screen.
    if ((await atEnd(page, i)) > 0) break;
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/phone-${i}-page.png` });
    if (i !== 1) continue;
    // The reader view, from the first page.
    await story(page, 'e2e_01').tap();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${dir}/phone-reader.png` });
    await overlay(page).locator('[data-id="reader-close"]').tap();
    await expect(overlay(page)).toBeHidden();
  }
  await phone.context.close();
});
