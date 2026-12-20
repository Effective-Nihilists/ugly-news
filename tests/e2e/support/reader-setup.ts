// Per-test setup shared by the reader specs: seed the local e2e database for
// the test account and subscribe it to the seed groups.
import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';
import type { TestAccount } from 'ugly-app/playwright';
import { SEED_GROUPS } from './reader-fixture';

export function seed(account: TestAccount, failingSiteId?: string): void {
  execFileSync(
    'pnpm',
    [
      'exec',
      'tsx',
      'tests/e2e/support/seed-reader.ts',
      account.userId,
      ...(failingSiteId ? [failingSiteId] : []),
    ],
    { stdio: 'inherit' },
  );
}

export async function subscribe(
  page: Page,
  account: TestAccount,
  /** The ranked feed: off by default, so the specs read newest first. */
  { rank = false }: { rank?: boolean } = {},
): Promise<void> {
  const res = await page.request.post('/api/readerPrefsSet', {
    headers: { Authorization: `Bearer ${account.token}` },
    data: {
      input: {
        ops: [
          ...SEED_GROUPS.map((groupId) => ({ op: 'subscribe', groupId })),
          // Past the first sign-in, so home opens the reader, not the groups page.
          { op: 'onboarded' },
          // A test that turns read tracking off must not leave it off.
          { op: 'trackRead', on: true },
          // Nor grouping.
          { op: 'groupStories', on: true },
          { op: 'rankFeed', on: rank },
          { op: 'showWhy', on: true },
          { op: 'batchSize', size: 20 },
        ],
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
