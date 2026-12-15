// The phone reader: landing page, swipe pager, read marks, menu popup and
// picture fallbacks, at 390×844 with touch. Stories come from the test-only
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

/** A finger drag across the middle of the screen; `left` moves to the next page. */
async function swipe(page: Page, dir: 'left' | 'right'): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const y = 520;
  const [from, to] = dir === 'left' ? [330, 50] : [50, 330];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: from, y }],
  });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from + ((to - from) * i) / steps, y }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await cdp.detach();
}

async function swipeTo(page: Page, dir: 'left' | 'right', index: number) {
  await swipe(page, dir);
  await expectAt(page, index);
}

const storyTitle = (page: Page, index: number) =>
  page.locator(`[data-pager-page="${index}"] h2`);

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

test('swipes through three stories, closes, reopens and sees only unread stories', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await expectAt(page, 0);

  // A swipe from the landing page opens the first story.
  await measure(page, () => swipeTo(page, 'left', 1));
  await expect(storyTitle(page, 1)).toHaveText(title('e2e_01'));
  // The meta line: site, author, age.
  await expect(page.locator('[data-pager-page="1"] article')).toContainText(
    'NPR News Ana Ruiz, ',
  );
  await swipeTo(page, 'left', 2);
  await expect(storyTitle(page, 2)).toHaveText(title('e2e_02'));
  await swipeTo(page, 'left', 3);
  await measure(page, () => swipeTo(page, 'left', 4));
  await expect(storyTitle(page, 4)).toHaveText(title('e2e_04'));

  // Close right after the swipe, then come back.
  await reopen(phone);
  await expect(count(phone.page)).toHaveText('9');
  await swipeTo(phone.page, 'left', 1);
  await expect(storyTitle(phone.page, 1)).toHaveText(title('e2e_04'));
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('swiping back marks nothing', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  // Swiping right from the landing page also opens the first story.
  await swipeTo(page, 'right', 1);
  await swipeTo(page, 'left', 2);
  await swipeTo(page, 'left', 3);
  // Back to the first story, then back again to the landing page.
  await measure(page, () => swipeTo(page, 'right', 2));
  await swipeTo(page, 'right', 1);
  await measure(page, () => swipeTo(page, 'right', 0));
  // Only the two stories moved forward past are read.
  await expect(count(page)).toHaveText('10');
  await reopen(phone);
  await expect(count(phone.page)).toHaveText('10');
  await swipeTo(phone.page, 'left', 1);
  await expect(storyTitle(phone.page, 1)).toHaveText(title('e2e_03'));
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
  await swipeTo(page, 'left', 1);
  await swipeTo(page, 'left', 2);
  await swipeTo(page, 'left', 3);

  const menu = page.getByRole('dialog', { name: 'Menu' });
  await measure(
    page,
    async () => {
      await control(page, 3, 'open-menu').tap();
      await expect(menu).toBeVisible();
    },
    () => menu,
  );
  await expect(menu.locator('[data-reader-count]')).toHaveText('10');
  await menu.locator('[data-id="menu-group-comics"]').tap();
  await expect(menu.locator('[data-id="menu-group-comics"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await menu.locator('[data-id="keep-reading"]').tap();
  await expect(menu).toBeHidden();

  await expectAt(page, 1);
  await expect(storyTitle(page, 1)).toHaveText(title('e2e_04'));
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('a story with a failed picture shows the text layout', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'left', 1);
  // The story before it has a ready picture.
  await expect(page.locator('[data-pager-page="1"] article img')).toHaveCount(
    1,
  );
  await swipeTo(page, 'left', 2);
  const article = page.locator('[data-pager-page="2"] article');
  await expect(article).toHaveAttribute('data-picture', 'none');
  await expect(article.locator('img')).toHaveCount(0);
  await expect(article.locator('h2')).toHaveText(title('e2e_02'));
  // Its feed text is shown, and the original is one tap away.
  await expect(article).toContainText('preparing it failed');
  await expect(
    article.locator('[data-id="see-original-e2e_02"]'),
  ).toHaveAttribute('target', '_blank');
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
  await swipeTo(page, 'left', 1);
  await expect(
    page.locator('[data-pager-page="1"] [data-id^="story-sign-in-"]'),
  ).toBeVisible();
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('"Back to the start" builds a fresh unread list', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  // Read every story (Unread, all groups), then reach the end page.
  for (let i = 1; i <= SEED_STORIES.length + 1; i++)
    await swipeTo(page, 'left', i);
  await expect(page.locator('[data-id="back-to-start"]')).toBeVisible();
  await page.locator('[data-id="back-to-start"]').tap();
  await expectAt(page, 0);
  await expect(count(page)).toHaveText('0');
  // The pager animates back from the end page; a swipe during that turn is
  // ignored, as with any page turn. Wait for it to land.
  await expect
    .poll(() =>
      page.locator('[data-pager-scroller]').evaluate((el) => el.scrollLeft),
    )
    .toBe(0);
  await page.waitForTimeout(200);
  // The new list has none of the stories just read.
  await swipeTo(page, 'left', 1);
  await expect(page.locator('[data-pager-page="1"]')).toContainText(
    'All caught up',
  );
  await expect(page.locator('[data-pager-page="1"] article')).toHaveCount(0);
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
  await page.screenshot({ path: `${dir}/phone-1-landing.png` });
  const shots: [number, string][] = [
    [1, 'news-with-picture'],
    [2, 'failed-picture-text'],
    [4, 'comic'],
    [5, 'visual'],
    [6, 'preview-only'],
    [7, 'pending-picture'],
  ];
  let at = 0;
  for (const [index, name] of shots) {
    while (at < index) {
      at++;
      await swipeTo(page, 'left', at);
    }
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/phone-${index + 1}-${name}.png` });
  }
  await control(page, at, 'open-menu').tap();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${dir}/phone-9-menu.png` });
  await phone.context.close();
});
