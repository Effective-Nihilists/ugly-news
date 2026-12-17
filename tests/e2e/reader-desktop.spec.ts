// The computer reader at 1440×900 with a mouse: landing page, full-height
// pages of up to five stories turned by the wheel or the keyboard, marks,
// "Keep this page unread" and the reader overlay. Stories come from the
// test-only seed script; the account is a testAccount() bot of its own (so
// this spec can run beside the phone one), never the owner's login.
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db PORT=4391 pnpm run dev
//   PORT=4391 UGLY_SQLITE_PATH=local/e2e.db pnpm exec playwright test reader-desktop
//
// The seed list packs into four pages by topic (packSpreads):
//   1 top news e2e_01 03 06 08 10 · 2 e2e_07 (tall comic, after the page it
//   came up in) · 3 tech e2e_02 05 09, topped up with the comic 04
//   · 4 e2e_11 (comic) 12 · then the end page (5).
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

const VIEWPORT = { width: 1440, height: 900 };
const VIEW = { w: VIEWPORT.width, h: VIEWPORT.height };

const title = (id: string): string => {
  const s = SEED_STORIES.find((x) => x.id === id);
  if (!s) throw new Error(`no seed story ${id}`);
  return s.title;
};

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'the inspection numbers are Chromium-only',
);

let account: TestAccount;

test.beforeAll(async () => {
  account = await testAccount('reader-e2e-desktop', {
    name: 'Reader e2e desktop',
  });
});

test.beforeEach(async ({ page }) => {
  seed(account);
  await subscribe(page, account);
});

interface Desk {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

async function openDesk(browser: Browser): Promise<Desk> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await authenticateAs(page, account);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}

async function reopen(desk: Desk): Promise<void> {
  await desk.page.close();
  desk.page = await desk.context.newPage();
  desk.page.on('pageerror', (e) => desk.errors.push(e.message));
  await desk.page.goto('/');
}

const count = (page: Page) => page.locator('[data-reader-count]').first();

/**
 * The list is on screen and the pager has settled. A turn that starts within
 * 100 ms of the pager sizing itself (on load, or after a window resize) is
 * undone by the framework Pager: the instant scroll it makes on a size change
 * leaves a 100 ms timer that clears its "animating" flag mid-turn, so the
 * turn's first scrollend reads as a user scroll back to the old page (traced
 * in the Task 15 report). Wait that out before the first turn.
 */
async function ready(page: Page, unread = '12'): Promise<void> {
  await expect(count(page)).toHaveText(unread);
  await page.waitForTimeout(300);
}

async function expectAt(page: Page, index: number): Promise<void> {
  await expect(page.locator('[data-reader-desktop]')).toHaveAttribute(
    'data-reader-index',
    String(index),
  );
  await expect(page.locator('[data-pager-index]')).toHaveAttribute(
    'data-pager-index',
    String(index),
  );
}

/** The pager has landed: no turn still animating. */
async function settled(page: Page, index: number): Promise<void> {
  await expectAt(page, index);
  await expect
    .poll(
      () =>
        page
          .locator('[data-pager-scroller]')
          .evaluate((el) => Math.round((el.scrollTop / el.clientHeight) * 100)),
      { intervals: [50] },
    )
    .toBe(index * 100);
}

/**
 * Pause after a turn lands. The framework Pager clears its "animating" flag
 * 100 ms after each turn ends, and a turn started inside that window is
 * snapped back by its own first scrollend (traced in the Task 15 report; a
 * real-user bug to fix in ugly-app). Under heavy machine load the timer fires
 * late, so this waits well past it.
 */
const SETTLE_MS = 300;

/**
 * One real wheel notch over the middle of the page. Pixel deltas (what Chrome
 * sends) turn one page per notch only when notches are about 300 ms apart, so
 * every notch waits for the last turn to land, then SETTLE_MS.
 */
async function notch(page: Page, to: number, dy = 100): Promise<void> {
  await page.mouse.move(VIEW.w / 2, VIEW.h / 2);
  await page.mouse.wheel(0, dy);
  await settled(page, to);
  await page.waitForTimeout(SETTLE_MS);
}

/** A key, then the turn it makes, then SETTLE_MS (as `notch`). */
async function press(page: Page, key: string, to: number): Promise<void> {
  await page.keyboard.press(key);
  await settled(page, to);
  await page.waitForTimeout(SETTLE_MS);
}

function measure(
  page: Page,
  label: string,
  action: () => Promise<void>,
  popup?: () => Locator,
): Promise<void> {
  return measureAction(page, action, {
    view: VIEW,
    insetTop: 0,
    label,
    ...(popup ? { popup } : {}),
  });
}

/**
 * A real mouse action (wheel notch or click), measured. Every rule holds
 * except long tasks, which are logged with the reason:
 *
 * Mouse input sent through Chrome's input path (CDP Input.dispatchMouseEvent,
 * as Playwright's mouse.wheel and click do) followed by a rAF-driven animation
 * (the Pager's scrollTop turn, the popup's spring) costs one 50-190 ms
 * BeginMainFrame with no page work in it: the trace shows nothing on any
 * renderer thread until the frame's rAF-aligned mouse move at its very end.
 * A bare page with no app code does the same (wheel + rAF scroll 6 of 6 runs,
 * click + rAF fade 5 of 6), and the same animations started by a key do not
 * (0 of 6 each). It shows more often under machine load.
 *
 * So the same app work is also measured from the keyboard with long tasks
 * enforced: the page turn ("keyboard paging works"), opening a story and
 * Next (Enter on the focused button).
 */
function measureMouse(
  page: Page,
  label: string,
  action: () => Promise<void>,
  popup?: () => Locator,
): Promise<void> {
  return measureAction(page, action, {
    view: VIEW,
    insetTop: 0,
    label,
    ...(popup ? { popup } : {}),
    longTasksKnown: 'Chrome mouse-input frame, see measureMouse',
  });
}

const story = (page: Page, id: string) =>
  page.locator(`[data-id="open-story-${id}"]`);
// The newest one: a closed overlay stays in the DOM for its ~200 ms exit fade.
const overlay = (page: Page) =>
  page.getByRole('dialog', { name: 'Story' }).last();

test('each wheel notch moves one page', async ({ browser }) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await expectAt(page, 0);
  await expect(page.locator('[data-reader-landing]')).toContainText(
    'Scroll to start reading',
  );

  await measureMouse(page, 'wheel landing -> 1', () => notch(page, 1));
  await expect(story(page, 'e2e_01')).toBeInViewport();
  await notch(page, 2);
  await expect(story(page, 'e2e_07')).toBeInViewport();
  await notch(page, 3);
  await measureMouse(page, 'wheel 3 -> 4', () => notch(page, 4));
  await expect(story(page, 'e2e_12')).toBeInViewport();

  // And back up one notch.
  await notch(page, 3, -100);
  await expect(story(page, 'e2e_05')).toBeInViewport();
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('turning a page marks its stories read; with tracking off nothing is', async ({
  browser,
}) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await notch(page, 1);
  await notch(page, 2);
  await notch(page, 3);

  // Owner, 2026-12-15: "Track read status" in the menu replaced "Keep this
  // page unread". Turn it off on page 3 (tech, e2e_02 to e2e_09).
  await expect(page.locator('[data-id^="keep-page-unread-"]')).toHaveCount(0);
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await page.locator('[data-id="open-menu-e2e_02"]').click();
  const track = menu.locator('[data-id="menu-track-read"]');
  await expect(track).toHaveAttribute('aria-pressed', 'true');
  await track.click();
  await expect(track).toHaveAttribute('aria-pressed', 'false');
  await menu.locator('[data-id="keep-reading"]').click();
  await expect(menu).toBeHidden();

  await notch(page, 4);

  // Only pages 1 and 2 (six stories) are read; the switch stays off after a
  // reload.
  await reopen(desk);
  await ready(desk.page, '6');
  await notch(desk.page, 1);
  await expect(story(desk.page, 'e2e_05')).toBeInViewport();
  await desk.page.locator('[data-id="open-menu-e2e_02"]').click();
  const menu2 = desk.page.getByRole('dialog', { name: 'Menu' });
  await expect(menu2.locator('[data-id="menu-track-read"]')).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  // "Mark all read" asks for a second tap, then empties the Unread list.
  const all = menu2.locator('[data-id="menu-mark-all-read"]');
  await all.click();
  await expect(all).toHaveText('Tap again to mark them all read');
  await all.click();
  await expect(all).toHaveText('All marked read');
  await expect(menu2.locator('[data-reader-count]')).toHaveText('0');
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('reader overlay next and previous move through stories', async ({
  browser,
}) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await notch(page, 1);

  const dialog = overlay(page);
  // From the keyboard first (long tasks enforced): Enter on the story.
  await measure(
    page,
    'Enter on story',
    async () => {
      await story(page, 'e2e_01').focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
    },
    () => dialog,
  );
  await expect(dialog.locator('h1')).toHaveText(title('e2e_01'));
  await dialog.locator('[data-id="reader-close"]').click();
  await expect(dialog).toBeHidden();

  // Then with the mouse.
  await measureMouse(
    page,
    'click story',
    async () => {
      await story(page, 'e2e_01').click();
      await expect(dialog).toBeVisible();
    },
    () => dialog,
  );
  await expect(dialog.locator('h1')).toHaveText(title('e2e_01'));
  await expect(dialog).toContainText('NPR News Ana Ruiz, ');
  const original = dialog.locator('[data-id="reader-original"]');
  await expect(original).toHaveAttribute('href', 'https://example.com/e2e_01');
  await expect(original).toHaveAttribute('target', '_blank');
  await expect(dialog.locator('[data-id="reader-prev"]')).toBeDisabled();

  const next = dialog.locator('[data-id="reader-next"]');
  await measure(
    page,
    'Enter on Next',
    async () => {
      await next.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.locator('h1')).toHaveText(title('e2e_03'));
    },
    () => dialog,
  );
  await measureMouse(
    page,
    'click Next',
    async () => {
      await next.click();
      await expect(dialog.locator('h1')).toHaveText(title('e2e_06'));
    },
    () => dialog,
  );
  await dialog.locator('[data-id="reader-prev"]').click();
  await expect(dialog.locator('h1')).toHaveText(title('e2e_03'));

  // Save from the overlay.
  const save = dialog.locator('[data-id="reader-save"]');
  await save.click();
  await expect(save).toHaveText('Saved');

  await measureMouse(page, 'click Close', async () => {
    await dialog.locator('[data-id="reader-close"]').click();
    await expect(dialog).toBeHidden();
  });
  await expectAt(page, 1);

  // Keys page again once the overlay is closed: back up to the landing page
  // (which marks nothing). Next follows the pages: opened e2e_01 and moved
  // forward past e2e_03; e2e_06 was only arrived at, and leaving it
  // backwards marks nothing.
  await page.keyboard.press('ArrowUp');
  await settled(page, 0);
  await expect(count(page)).toHaveText('10');
  await reopen(desk);
  await ready(desk.page, '10');
  await notch(desk.page, 1);
  // Now the newest unread story is tech, so the first page is.
  await expect(story(desk.page, 'e2e_02')).toBeInViewport();
  await expect(story(desk.page, 'e2e_01')).toHaveCount(0);
  await expect(story(desk.page, 'e2e_03')).toHaveCount(0);
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('outside Studio a preview story offers Ugly Studio and the original', async ({
  browser,
}) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await notch(page, 1);
  await story(page, 'e2e_06').click();
  const dialog = overlay(page);
  await expect(dialog.locator('h1')).toHaveText(title('e2e_06'));
  await expect(dialog.locator('[data-reader-text]')).toHaveAttribute(
    'data-reader-text',
    'feed',
  );
  const ad = dialog.locator('[data-id="studio-ad-e2e_06"]');
  await expect(ad).toContainText('This site only shares a preview.');
  await expect(dialog.locator('[data-id="get-studio-e2e_06"]')).toHaveAttribute(
    'href',
    'https://studio.ugly.bot',
  );
  await expect(dialog.locator('[data-id="reader-original"]')).toHaveAttribute(
    'target',
    '_blank',
  );
  // A full feed post needs no Studio.
  await dialog.locator('[data-id="reader-prev"]').click();
  await expect(dialog.locator('h1')).toHaveText(title('e2e_03'));
  await expect(dialog.locator('[data-id^="studio-ad-"]')).toHaveCount(0);
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('inside Studio a preview story shows the page read with the user session', async ({
  browser,
}) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  // Studio's bridge, faked: browse is granted, and the page it "loads" has
  // the full story inside page furniture and a script. An older Studio: it
  // does not know browse.extractStream, so the read falls back to extract.
  await page.addInitScript(() => {
    const words = (n: number): string =>
      Array.from(
        { length: n },
        (_, i) =>
          `<p>Full story paragraph ${i}, with enough plain words to read like the reporting it is.</p>`,
      ).join('');
    const calls: string[] = [];
    Object.assign(window, {
      __studioCalls: calls,
      UglyNative: {
        platform: 'desktop',
        invoke: (channel: string, payload: { url?: string }) => {
          calls.push(`${channel} ${payload?.url ?? ''}`.trim());
          if (channel === 'permissions.query')
            return Promise.resolve({ granted: { browse: 'granted' } });
          if (channel === 'browse.extractStream')
            return Promise.reject(
              new Error('NativeUnavailable: browse.extractStream'),
            );
          if (channel === 'browse.extract')
            return Promise.resolve({
              url: payload.url,
              title: 'Story',
              format: 'html',
              content: `<html><head><title>Story</title></head><body><nav>Menu</nav><article><h1>Story</h1>${words(12)}<script>window.__ran = 1</script></article><footer>Footer</footer></body></html>`,
              length: 1,
            });
          return Promise.resolve(undefined);
        },
        subscribe: () => () => undefined,
      },
    });
  });
  await page.goto('/');
  await ready(page);
  await notch(page, 1);
  await story(page, 'e2e_06').click();
  const dialog = overlay(page);
  await expect(dialog.locator('h1')).toHaveText(title('e2e_06'));
  const text = dialog.locator('[data-reader-text]');
  await expect(text).toHaveAttribute('data-reader-text', 'page');
  await expect(text).toContainText('Full story paragraph 11');
  await expect(text).not.toContainText('Footer');
  await expect(dialog.locator('[data-id^="studio-ad-"]')).toHaveCount(0);
  await expect(dialog.locator('[data-id^="page-failed-"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBe(
    undefined,
  );
  const calls = await page.evaluate(
    () => (window as unknown as { __studioCalls: string[] }).__studioCalls,
  );
  // Only summary-only stories are read: never the full feed posts around it.
  expect(calls.filter((c) => c.startsWith('browse.extract'))).toEqual([
    'browse.extractStream https://example.com/e2e_06',
    'browse.extract https://example.com/e2e_06',
  ]);
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('keyboard paging works', async ({ browser }) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await measure(page, 'ArrowDown landing -> 1', async () => {
    await page.keyboard.press('ArrowDown');
    await settled(page, 1);
  });
  await page.waitForTimeout(SETTLE_MS);
  await press(page, 'PageDown', 2);
  await press(page, 'Space', 3);
  await press(page, 'ArrowUp', 2);
  await press(page, 'PageUp', 1);
  await press(page, 'Shift+Space', 0);
  // The start button also opens the first page.
  await page.locator('[data-id="start-reading"]').click();
  await settled(page, 1);
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

test('the layout follows the window width', async ({ browser }) => {
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await notch(page, 1);
  await notch(page, 2);
  // Narrower, still a computer: the same reader, on the same page.
  await page.setViewportSize({ width: 1000, height: 800 });
  await settled(page, 2);
  await page.waitForTimeout(300);
  await expect(story(page, 'e2e_07')).toBeInViewport();
  // Under 900 px: the phone reader.
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(page.locator('[data-reader-pager]')).toBeVisible();
  await expect(page.locator('[data-reader-desktop]')).toHaveCount(0);
  await page.setViewportSize(VIEWPORT);
  await expect(page.locator('[data-reader-desktop]')).toBeVisible();
  expect(desk.errors).toEqual([]);
  await desk.context.close();
});

// Screenshots for comparing with the mockup by eye. Off unless READER_SHOTS
// names a directory.
test('desktop screenshots', async ({ browser }) => {
  const dir = process.env['READER_SHOTS'];
  test.skip(!dir, 'set READER_SHOTS to a directory to save screenshots');
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const desk = await openDesk(browser);
  const { page } = desk;
  await page.goto('/');
  await ready(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${dir}/desktop-0-landing.png` });
  // The seed fills four pages.
  for (let to = 1; to <= 4; to++) {
    await notch(page, to);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${dir}/desktop-${to}-page.png` });
  }
  await notch(page, 3, -100);
  await notch(page, 2, -100);
  await notch(page, 1, -100);
  await story(page, 'e2e_01').click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${dir}/desktop-8-reader.png` });
  await overlay(page).locator('[data-id="reader-close"]').click();
  await page.waitForTimeout(500);
  await page.locator('[data-id="open-menu-e2e_01"]').click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${dir}/desktop-9-menu.png` });
  await desk.context.close();
});
