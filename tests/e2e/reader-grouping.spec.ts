// The same story from several followed sites, shown once (owner, 2026-12-16).
// The seed files two other sites' versions into e2e_01's group
// (SEED_VERSIONS): its card says "+2 sources", the reader view switches
// between the versions, and the Settings switch turns grouping off.
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db PORT=4391 pnpm run dev
//   PORT=4391 UGLY_SQLITE_PATH=local/e2e.db pnpm exec playwright test reader-grouping
import { expect, test, type Page } from '@playwright/test';
import {
  authenticateAs,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import { SEED_STORIES, SEED_VERSIONS } from './support/reader-fixture';
import { seed, subscribe } from './support/reader-setup';

const VIEWPORT = { width: 1440, height: 900 };

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'one browser is enough for the grouping flow',
);

let account: TestAccount;

test.beforeAll(async () => {
  account = await testAccount('reader-e2e-grouping', {
    name: 'Reader e2e grouping',
  });
});

test.beforeEach(async ({ page }) => {
  seed(account);
  await subscribe(page, account);
});

const lead = SEED_STORIES[0]!;
const [v2, v3] = SEED_VERSIONS as [
  (typeof SEED_VERSIONS)[number],
  (typeof SEED_VERSIONS)[number],
];
const story = (page: Page, id: string) =>
  page.locator(`[data-id="open-story-${id}"]`);
const count = (page: Page) => page.locator('[data-reader-count]').first();

async function firstPage(page: Page, unread: string): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await authenticateAs(page, account);
  await page.goto('/');
  await expect(count(page)).toHaveText(unread);
  await page.waitForTimeout(300);
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.mouse.wheel(0, 100);
  await expect(page.locator('[data-reader-desktop]')).toHaveAttribute(
    'data-reader-index',
    '1',
  );
}

test('one card for the group, and the reader view switches between its sources', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Twelve cards: the two versions ride on e2e_01's card.
  await firstPage(page, '12');
  const card = story(page, lead.id);
  await expect(card).toBeInViewport();
  await expect(card.locator(`[data-id="sources-${lead.id}"]`)).toHaveText(
    '+2 sources',
  );
  await expect(story(page, v2.id)).toHaveCount(0);

  await card.click();
  const dialog = page.getByRole('dialog', { name: 'Story' }).last();
  await expect(dialog.locator('h1')).toHaveText(lead.title);
  const chips = dialog.locator('[data-id="story-sources"]');
  await expect(chips.getByRole('button')).toHaveText([
    'NPR News',
    'BBC Top Stories',
    'The Verge',
  ]);
  await expect(
    dialog.locator(`[data-id="story-source-${lead.id}"]`),
  ).toHaveAttribute('aria-pressed', 'true');

  // A chip shows that site's version in place, with its own link.
  await dialog.locator(`[data-id="story-source-${v2.id}"]`).click();
  await expect(dialog.locator('h1')).toHaveText(v2.title);
  await expect(dialog.locator('[data-id="reader-original"]')).toHaveAttribute(
    'href',
    `https://example.com/${v2.id}`,
  );
  // Other coverage, after the story, lists the rest and opens them too.
  const other = dialog.locator('[data-id="other-coverage"]');
  await expect(other).toContainText(lead.title);
  await other.locator(`[data-id="other-coverage-${v3.id}"]`).click();
  await expect(dialog.locator('h1')).toHaveText(v3.title);

  await dialog.locator('[data-id="reader-close"]').click();
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test('grouping turned off in Settings shows every version on its own', async ({
  page,
}) => {
  await authenticateAs(page, account);
  await page.setViewportSize(VIEWPORT);
  await page.goto('/settings');
  const toggle = page.locator('[data-id="settings-group-stories"]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  // Fourteen stories now; the lead card has no source count.
  await firstPage(page, '14');
  await expect(
    story(page, lead.id).locator(`[data-id="sources-${lead.id}"]`),
  ).toHaveCount(0);
});
