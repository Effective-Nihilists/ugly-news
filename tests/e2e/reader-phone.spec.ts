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
  {
    signedIn = true,
    insets = true,
    userAgent,
  }: { signedIn?: boolean; insets?: boolean; userAgent?: string } = {},
): Promise<Phone> {
  const context = await browser.newContext({
    ...PHONE,
    ...(userAgent ? { userAgent } : {}),
  });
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

// The tab bar (owner, 2026-12-16): Feed, Follow, Saved, Settings. Tapping
// Feed while on it opens the menu the menu button used to.
const tab = (page: Page, name: string) =>
  page.locator(`[data-id="tab-${name}"]`);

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
  // Pages are by topic, so the rest packs anew: none of what was read shows,
  // and the third page's first story is still on the first page.
  const after = await pageIds(phone.page, 1);
  expect(after.filter((id) => [...first, ...second].includes(id))).toEqual([]);
  expect(after.concat(await pageIds(phone.page, 2))).toContain(third[0]);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

// Owner, 2026-12-15: the controls stay put while the stories scroll.
// Owner, 2026-12-15: in Studio's iPhone app the reader scrolled past the
// landing page by itself on load. Whatever moves the scroller, a page turn
// before any touch, key, wheel or click goes back to the landing page.
test('a scroll nobody made on load goes back to the landing page', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await expectAt(page, 0);
  const refused = page.waitForEvent('console', (m) =>
    m.text().includes('[reader/pager] refused'),
  );
  // One page: the pager's height, above the tab bar.
  const pageHeight = await page
    .locator('[data-pager-scroller]')
    .evaluate((el) => {
      el.scrollTop = el.clientHeight;
      return el.clientHeight;
    });
  // One line, with the timeline since load: where it started and the scroll.
  const line = (await refused).text();
  expect(line).toContain('refused 0->1 before any input');
  expect(line).toMatch(/\d+:start h=\d+ vh=\d+ vis=visible/);
  expect(line).toMatch(new RegExp(`\\d+:scroll=${pageHeight}`));
  await expect
    .poll(() =>
      page.locator('[data-pager-scroller]').evaluate((el) => el.scrollTop),
    )
    .toBe(0);
  await expectAt(page, 0);
  // A real swipe still turns the page.
  await swipeTo(page, 'up', 1);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('the tab bar stays put during a swipe', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  await expect(page.locator('[data-id^="keep-page-unread-"]')).toHaveCount(0);
  const menu = tab(page, 'feed');
  const before = await menu.boundingBox();
  const firstStory = page
    .locator('[data-pager-page="1"] [data-id^="open-story-"]')
    .first();
  const storyBefore = await firstStory.boundingBox();
  // Finger down and halfway up the screen, still held.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: 195, y: 700 }],
  });
  for (let y = 690; y >= 400; y -= 10) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 195, y }],
    });
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(150);
  const storyMid = await firstStory.boundingBox();
  // The page moved under the finger; the buttons did not.
  expect(storyBefore!.y - storyMid!.y).toBeGreaterThan(100);
  expect(await menu.boundingBox()).toEqual(before);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await cdp.detach();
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

test('tapping a story opens it, with Back, Share, Save and the original on one row', async ({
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
  // Owner, 2026-12-15: no Previous or Next on a phone; Share, Save and See
  // original sit on the Back button's row.
  await expect(dialog.locator('[data-id="reader-next"]')).toHaveCount(0);
  await expect(dialog.locator('[data-id="reader-prev"]')).toHaveCount(0);
  const middle = async (id: string) => {
    const box = await dialog.locator(`[data-id="${id}"]`).boundingBox();
    return Math.round(box!.y + box!.height / 2);
  };
  const row = await middle('reader-close');
  for (const id of ['reader-share', 'reader-save', 'reader-original'])
    expect(await middle(id), id).toBe(row);
  // Owner, 2026-12-15: that row is at the bottom, above the home indicator,
  // and the story starts below the notch.
  const back = (await dialog
    .locator('[data-id="reader-close"]')
    .boundingBox())!;
  expect(back.y + back.height).toBeGreaterThan(844 - INSETS.bottom - 60);
  expect(back.y + back.height).toBeLessThanOrEqual(844 - INSETS.bottom);
  const site = (await dialog.locator('article p').first().boundingBox())!;
  expect(site.y).toBeGreaterThanOrEqual(INSETS.top);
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
      await tab(page, 'feed').tap();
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

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Swipe to the page with the preview-only story (e2e_06) and open it. */
async function openPreviewStory(page: Page): Promise<Locator> {
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  for (let i = 1; i <= 5; i++) {
    await swipeTo(page, 'up', i);
    if ((await pageIds(page, i)).includes('e2e_06')) break;
  }
  await story(page, 'e2e_06').tap();
  const dialog = overlay(page);
  await expect(dialog.locator('h1')).toHaveText(title('e2e_06'));
  return dialog;
}

test('in a phone browser a preview story offers the original, not Studio', async ({
  browser,
}) => {
  const phone = await openPhone(browser, { userAgent: IPHONE_SAFARI });
  const dialog = await openPreviewStory(phone.page);
  await expect(dialog.locator('[data-reader-text]')).toHaveAttribute(
    'data-reader-text',
    'feed',
  );
  await expect(dialog.locator('[data-id="preview-only-e2e_06"]')).toHaveText(
    'This site only shares a preview.',
  );
  // Studio's phone apps are not in the stores: no ad on a phone.
  await expect(dialog.locator('[data-id^="studio-ad-"]')).toHaveCount(0);
  await expect(dialog.locator('[data-id="reader-original"]')).toHaveAttribute(
    'href',
    'https://example.com/e2e_06',
  );
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test("in Studio's phone app a preview story is read on the phone itself", async ({
  browser,
}) => {
  const phone = await openPhone(browser, { userAgent: IPHONE_SAFARI });
  const { page } = phone;
  // The iOS app's bridge, faked. It streams the read (browse.extractStream):
  // load progress, then an early read once the DOM is parsed, and holds the
  // final read until the test lets it finish. No desktop is paired, so a
  // browse call that went to the desktop proxy would fail.
  await page.addInitScript(() => {
    const story = (word: string) =>
      `<html><head><title>Story</title></head><body><nav>Menu</nav><article><h1>Story</h1>${Array.from(
        { length: 12 },
        (_, i) =>
          `<p>${word} story paragraph ${i}, with enough plain words to read like the reporting it is.</p>`,
      ).join('')}</article><footer>Footer</footer></body></html>`;
    const calls: string[] = [];
    const listeners = new Map<string, (d: unknown) => void>();
    Object.assign(window, {
      __studioCalls: calls,
      UglyNative: {
        platform: 'ios',
        invoke: (
          channel: string,
          payload: { url?: string; id?: string } | undefined,
        ) => {
          calls.push(`${channel} ${payload?.url ?? ''}`.trim());
          if (channel === 'browse.extractStream') {
            const emit = (d: unknown) =>
              listeners.get(`browse.progress:${payload?.id}`)?.(d);
            const page = (word: string) => ({
              url: payload?.url,
              title: 'Story',
              format: 'html',
              content: story(word),
              length: 1,
            });
            emit({ stage: 'loading' });
            emit({ stage: 'loading', progress: 0.4 });
            setTimeout(() => {
              emit({ stage: 'interactive', page: page('Early') });
            }, 200);
            return new Promise((resolve) => {
              Object.assign(window, {
                __finishRead: () => {
                  emit({ stage: 'loaded', progress: 1 });
                  resolve(page('Phone'));
                },
              });
            });
          }
          return Promise.resolve(undefined);
        },
        subscribe: (event: string, cb: (d: unknown) => void) => {
          listeners.set(event, cb);
          return () => {
            listeners.delete(event);
          };
        },
      },
    });
  });
  const dialog = await openPreviewStory(page);
  const text = dialog.locator('[data-reader-text]');
  // The early read shows before the page has finished loading.
  await expect(text).toHaveAttribute('data-reader-text', 'page');
  await expect(text).toContainText('Early story paragraph 11');
  await expect(text).not.toContainText('Footer');
  // Then the final read replaces it.
  await page.evaluate(() => {
    (window as unknown as { __finishRead: () => void }).__finishRead();
  });
  await expect(text).toContainText('Phone story paragraph 11');
  await expect(dialog.locator('[data-id^="studio-ad-"]')).toHaveCount(0);
  const calls = await page.evaluate(
    () => (window as unknown as { __studioCalls: string[] }).__studioCalls,
  );
  expect(calls.filter((c) => c.startsWith('browse.'))).toEqual([
    'browse.extractStream https://example.com/e2e_06',
  ]);
  // The read never asked a desktop's grant store first.
  expect(calls.filter((c) => c.startsWith('permissions.'))).toEqual([]);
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

// Owner, 2026-12-16: a docked tab bar. The other tabs show the groups, the
// saved stories and the settings above it, and Feed comes back to the same
// page.
test('the tab bar switches screens and Feed keeps its page', async ({
  browser,
}) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  // Owner, 2026-12-20: no count bubble on the Feed tab.
  await expect(page.locator('[data-tab-badge]')).toHaveCount(0);
  await swipeTo(page, 'up', 1);
  await swipeTo(page, 'up', 2);
  const second = await pageIds(page, 2);

  await tab(page, 'follow').tap();
  await expect(tab(page, 'follow')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-id^="follow-"]').first()).toBeVisible();
  await expect(page.locator('[data-id="groups-back-home"]')).toHaveCount(0);

  await tab(page, 'saved').tap();
  await expect(page.locator('[data-id="saved-scroll"]')).toBeVisible();
  await expect(page.locator('h1')).toHaveText('Saved');

  await tab(page, 'settings').tap();
  await expect(page.locator('[data-id="settings-track-read"]')).toBeVisible();
  await expect(page.locator('[data-id="settings-back-home"]')).toHaveCount(0);

  await tab(page, 'feed').tap();
  await expectAt(page, 2);
  expect(await pageIds(page, 2)).toEqual(second);
  // The bar sits below the stories: nothing on the page runs under it.
  const bar = await page.locator('[data-reader-tabbar]').boundingBox();
  for (const id of second) {
    const box = await story(page, id).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y);
  }
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

// Feedback 2026-12-17, "I lost my place when phone rotated": a phone on its
// side is over 900 px wide, which used to swap in the computer's reader at
// the landing page. It stays the phone reader, on the same page.
test('turning the phone keeps the reader on its page', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  await swipeTo(page, 'up', 2);
  const second = await pageIds(page, 2);

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(pager(page)).toBeVisible();
  await expect(page.locator('[data-reader-desktop]')).toHaveCount(0);
  await expectAt(page, 2);
  await expect(story(page, second[0]!)).toBeInViewport();
  await page.waitForTimeout(800);
  mkdirSync('test-results/phone', { recursive: true });
  await page.screenshot({ path: 'test-results/phone/landscape.png' });

  // A Pro Max on its side is wider than the computer layout's 900 px.
  await page.setViewportSize({ width: 932, height: 430 });
  await expect(page.locator('[data-reader-desktop]')).toHaveCount(0);
  await expectAt(page, 2);

  await page.setViewportSize(PHONE.viewport);
  await expectAt(page, 2);
  expect(await pageIds(page, 2)).toEqual(second);
  await expect(story(page, second[0]!)).toBeInViewport();
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

// An iPad crosses the 900 px line when it turns: portrait is the phone
// reader, landscape the computer's. The switch remounts the reader, which
// used to start over on the landing page with a fresh list. Now the reader
// arriving opens on the page holding the story that was on screen, with the
// same list.
test('turning an iPad across 900 px keeps the place', async ({ browser }) => {
  const phone = await openPhone(browser);
  const { page } = phone;
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  await expect(count(page)).toHaveText('12');
  await swipeTo(page, 'up', 1);
  await swipeTo(page, 'up', 2);
  const anchor = (await pageIds(page, 2))[0]!;

  await page.setViewportSize({ width: 1180, height: 820 });
  const desktop = page.locator('[data-reader-desktop]');
  await expect(desktop).toBeVisible();
  await expect(desktop).not.toHaveAttribute('data-reader-index', '0');
  await expect(story(page, anchor)).toBeInViewport();
  await page.waitForTimeout(800);
  mkdirSync('test-results/phone', { recursive: true });
  await page.screenshot({ path: 'test-results/phone/ipad-landscape.png' });

  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(pager(page)).toBeVisible();
  await expect(pager(page)).not.toHaveAttribute('data-reader-index', '0');
  await expect(story(page, anchor)).toBeInViewport();
  await page.screenshot({ path: 'test-results/phone/ipad-portrait.png' });
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});
