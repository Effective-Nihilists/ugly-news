// The phone reader: landing page, swipe pager, read marks, menu popup and
// picture fallbacks, at 390×844 with touch. Stories come from the test-only
// seed script (direct writes to the local e2e SQLite file); the account is a
// testAccount() bot, never the owner's login.
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db PORT=4391 pnpm run dev
//   PORT=4391 pnpm run test:e2e -- reader-phone --project=chromium
import { execFileSync } from 'node:child_process';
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
  inspectMark,
  inspectRead,
  testAccount,
  type DOMRectLike,
  type TestAccount,
} from 'ugly-app/playwright';
import { SEED_GROUPS, SEED_STORIES } from './support/reader-fixture';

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

function seed(): void {
  execFileSync(
    'pnpm',
    ['exec', 'tsx', 'tests/e2e/support/seed-reader.ts', account.userId],
    { stdio: 'inherit' },
  );
}

async function subscribe(page: Page): Promise<void> {
  const res = await page.request.post('/api/readerPrefsSet', {
    headers: { Authorization: `Bearer ${account.token}` },
    data: {
      input: {
        ops: SEED_GROUPS.map((groupId) => ({ op: 'subscribe', groupId })),
      },
    },
  });
  expect(res.ok()).toBe(true);
  // The dev server must be reading the e2e database the seed wrote.
  const story = await page.request.post('/api/readerStory', {
    headers: { Authorization: `Bearer ${account.token}` },
    data: { input: { storyId: 'e2e_01' } },
  });
  const body = JSON.stringify(await story.json());
  expect(
    body,
    'the dev server is not on local/e2e.db: start it with UGLY_SQLITE_PATH=local/e2e.db',
  ).toContain('e2e_01');
}

interface Phone {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

async function openPhone(browser: Browser, signedIn = true): Promise<Phone> {
  const context = await browser.newContext(PHONE);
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

function onScreen(r: DOMRectLike): boolean {
  return r.x < VIEW.w && r.x + r.w > 0 && r.y < VIEW.h && r.y + r.h > 0;
}

/**
 * Fake an iPhone's notch and home indicator, then read the UX report.
 *
 * expectClean() cannot be used as is: its safe-area scan flags every control
 * outside the safe rectangle, including the Pager's neighbour pages (mounted
 * one screen to the left and right) and story text below the fold that the
 * reader scrolls to. Those are not on screen. This applies the same rules to
 * what is on screen: no overlapping controls, no control stuck under the
 * notch or home indicator, no seams, little layout shift.
 */
async function expectCleanWithInsets(
  page: Page,
  popup?: Locator,
): Promise<void> {
  await page.addStyleTag({
    content:
      ':root{--safe-area-inset-top:47px !important;--safe-area-inset-bottom:34px !important}',
  });
  // Let page turns and the popup's slide-in (250 ms) finish first.
  await page.waitForTimeout(500);
  const report = await inspectRead(page, await inspectMark(page));
  // The scan has no notion of what is covered: with a popup open, only the
  // popup's own controls can overlap each other.
  const inPopup = popup
    ? new Set([
        `div[role=dialog]`,
        ...(
          await popup
            .locator('[data-id]')
            .evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))
        ).map((id) => `[data-id=${id}]`),
      ])
    : null;
  const overlaps = report.overlaps.filter(
    (o) =>
      onScreen(o.a.rect) &&
      onScreen(o.b.rect) &&
      (!inPopup || (inPopup.has(o.a.selector) && inPopup.has(o.b.selector))),
  );
  // Reachable controls across the bottom inset scroll clear of it.
  const blocking = report.safeAreaViolations.filter(
    (v) => onScreen(v.rect) && (v.reachable === false || v.rect.y < 47),
  );
  console.log(
    '[ux]',
    JSON.stringify({
      overlapsAll: report.overlaps.length,
      overlapsOnScreen: overlaps.length,
      safeAreaAll: report.safeAreaViolations.length,
      safeAreaBlocking: blocking,
      seams: report.safeAreaSeams,
      cls: Number(report.cls.total.toFixed(3)),
    }),
  );
  expect(
    overlaps.map((o) => `${o.a.selector}<->${o.b.selector}`),
    'overlapping controls on screen',
  ).toEqual([]);
  expect(
    blocking.map((v) => `${v.selector}(${v.side})`),
    'controls under the notch or home indicator',
  ).toEqual([]);
  expect(report.safeAreaSeams, 'seams under the insets').toEqual([]);
  expect(report.keyboard.coveredInputs).toEqual([]);
  expect(report.cls.total, 'layout shift').toBeLessThan(0.25);
}

test.beforeEach(async ({ page }) => {
  seed();
  await subscribe(page);
});

test('swipes through three stories, closes, reopens and sees only unread stories', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await expectAt(page, 0);
  await expectCleanWithInsets(page);

  // A swipe from the landing page opens the first story.
  await swipeTo(page, 'left', 1);
  await expect(storyTitle(page, 1)).toHaveText(title('e2e_01'));
  await swipeTo(page, 'left', 2);
  await expect(storyTitle(page, 2)).toHaveText(title('e2e_02'));
  await swipeTo(page, 'left', 3);
  await swipeTo(page, 'left', 4);
  await expect(storyTitle(page, 4)).toHaveText(title('e2e_04'));
  await expectCleanWithInsets(page);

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
  await swipeTo(page, 'right', 2);
  await swipeTo(page, 'right', 1);
  await swipeTo(page, 'right', 0);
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

  await page.locator('[data-pager-page="3"] [data-id="open-menu"]').click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-reader-count]')).toHaveText('10');
  await expectCleanWithInsets(page, menu);
  await menu.locator('[data-id="group-comics"]').click();
  await expect(menu.locator('[data-id="group-comics"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await menu.locator('[data-id="keep-reading"]').click();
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
  await expect(article.locator('[data-id="see-original"]')).toHaveAttribute(
    'target',
    '_blank',
  );
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('signed-out visitors see built-in groups and a sign-in prompt', async ({
  browser,
}) => {
  const phone = await openPhone(browser, false);
  const { page } = phone;
  await page.goto('/');
  await expect(
    page.locator('[data-id="group-top-news"]').first(),
  ).toBeVisible();
  await expect(page.locator('[data-id="sign-in"]').first()).toBeVisible();
  await expect(count(page)).not.toHaveText(/^\s*$/);
  await swipeTo(page, 'left', 1);
  await expect(
    page.locator('[data-pager-page="1"] [data-id="sign-in"]'),
  ).toBeVisible();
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
  const phone = await openPhone(browser);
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
  await page.locator(`[data-pager-page="${at}"] [data-id="open-menu"]`).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${dir}/phone-9-menu.png` });
  await phone.context.close();
});
