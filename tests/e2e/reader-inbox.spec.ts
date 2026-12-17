// The newsletter inbox page (/inbox): owners see the newest emails and open
// one; anyone else is refused. The owner test needs the dev server started
// with ADMIN_USER_IDS=<the inbox account's id> and INBOX_OWNER_ID set to the
// same id for this run; without it, only the refusal is checked.
import { expect, test } from '@playwright/test';
import {
  authenticateAs,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import { seed } from './support/reader-setup';

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'the reader specs run on Chromium',
);

let owner: TestAccount;
let guest: TestAccount;

test.beforeAll(async () => {
  owner = await testAccount('reader-e2e-inbox', { name: 'Reader e2e inbox' });
  guest = await testAccount('reader-e2e-inbox-guest', {
    name: 'Reader e2e inbox guest',
  });
  seed(owner);
});

test('the owner sees the emails and opens one', async ({ page }) => {
  test.skip(
    process.env['INBOX_OWNER_ID'] !== owner.userId,
    `start the dev server with ADMIN_USER_IDS=${owner.userId} and set INBOX_OWNER_ID`,
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await authenticateAs(page, owner);
  await page.goto('/inbox');
  const first = page.locator('[data-id="inbox-mail-e2e_inbox_1"]');
  await expect(first).toContainText('Markets slide as rates rise');
  await expect(first).toContainText('Stories');
  await expect(
    page.locator('[data-id="inbox-mail-e2e_inbox_2"]'),
  ).toContainText('Skipped');
  await first.click();
  await expect(page.getByText('Oil steady')).toBeVisible();
  await expect(
    page
      .frameLocator('iframe')
      .getByText('Body of Markets slide as rates rise'),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('anyone else is refused', async ({ page }) => {
  await authenticateAs(page, guest);
  await page.goto('/inbox');
  await expect(page.getByText(/Could not load/)).toBeVisible();
  await expect(page.locator('[data-id^="inbox-mail-"]')).toHaveCount(0);
});
