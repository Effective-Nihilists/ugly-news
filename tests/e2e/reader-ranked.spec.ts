// The ranked Unread list on a computer: cold start puts the story most of the
// reader's sites carry first with its why tag, opening a story is recorded for
// the taste (read back from the e2e database), and "Rank for me" off gives the
// plain newest-first list without tags.
//
// Needs the dev server on the e2e database:
//   UGLY_SQLITE_PATH=local/e2e.db PORT=4391 pnpm run dev
//   PORT=4391 UGLY_SQLITE_PATH=local/e2e.db pnpm exec playwright test reader-ranked
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import {
  authenticateAs,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import { E2E_DB_PATH } from './support/reader-fixture';
import { seed, subscribe } from './support/reader-setup';

interface SyncDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => SyncDb;
};

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'one browser is enough',
);

let account: TestAccount;

test.beforeAll(async () => {
  account = await testAccount('reader-e2e-ranked', {
    name: 'Reader e2e ranked',
  });
});

const VIEWPORT = { width: 1440, height: 900 };

async function ready(page: Page): Promise<void> {
  await expect(page.locator('[data-reader-count]').first()).toHaveText('12');
  await page.waitForTimeout(300);
}

async function firstPage(page: Page): Promise<void> {
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.mouse.wheel(0, 100);
  await expect(page.locator('[data-pager-index]')).toHaveAttribute(
    'data-pager-index',
    '1',
  );
}

/** The account's ranking counters for today, read from the e2e database. */
function counters(): Record<string, number> {
  const db = new DatabaseSync(E2E_DB_PATH);
  const rows = db
    .prepare(
      `SELECT json_extract(data,'$.counts') AS counts FROM "readerEngageDay"
       WHERE json_extract(data,'$.userId') = ?`,
    )
    .all(account.userId) as { counts: string }[];
  const out: Record<string, number> = {};
  for (const r of rows)
    for (const [k, n] of Object.entries(
      JSON.parse(r.counts) as Record<string, number>,
    ))
      out[k] = (out[k] ?? 0) + n;
  return out;
}

test('ranked: the story your sites share leads, says why, and opening it is recorded', async ({
  browser,
}) => {
  seed(account);
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await authenticateAs(page, account);
  await subscribe(page, account, { rank: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await ready(page);
  await firstPage(page);

  await expect(page.locator('[data-id="why-e2e_01"]')).toHaveText(
    '3 of your sites',
  );
  const before = counters()['open_b1'] ?? 0;
  expect(before).toBe(0);
  expect(counters()['shown_b1'] ?? 0).toBeGreaterThan(0);

  await page.locator('[data-id="open-story-e2e_01"]').click();
  await expect(
    page.getByRole('dialog', { name: 'Story' }).last(),
  ).toBeVisible();
  await expect(
    page.locator('[data-id="less-like-this-e2e_01"]').last(),
  ).toBeVisible();
  // Events go out every 5 seconds.
  await expect
    .poll(() => counters()['open_b1'] ?? 0, { timeout: 15_000 })
    .toBe(before + 1);
  expect(errors).toEqual([]);
  await context.close();
});

test('rank off: the plain list, no why tags', async ({ browser }) => {
  seed(account);
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await authenticateAs(page, account);
  await subscribe(page, account, { rank: false });
  await page.goto('/');
  await ready(page);
  await firstPage(page);
  await expect(page.locator('[data-id="open-story-e2e_01"]')).toBeVisible();
  await expect(page.locator('[data-id^="why-"]')).toHaveCount(0);
  await context.close();
});

test('settings show the ranking controls', async ({ browser }) => {
  seed(account);
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await authenticateAs(page, account);
  await subscribe(page, account, { rank: true });
  await page.goto('/settings');
  const rank = page.locator('[data-id="settings-rank-feed"]');
  await expect(rank).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-id="settings-batch-20"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="settings-batch-50"]').click();
  await expect(page.locator('[data-id="settings-batch-50"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="settings-reset-taste"]').click();
  await expect(page.locator('[data-id="settings-reset-taste"]')).toHaveText(
    'Reset done',
  );
  await rank.click();
  await expect(rank).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-id="settings-batch-50"]')).toHaveCount(0);
  await context.close();
});
