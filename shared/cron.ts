import { defineWorker, defineWorkers, z } from 'ugly-app/shared';

// Hourly and daily Cloudflare Cron Triggers for the reader's workers. Workers
// WITH a `schedule` run on cron (and Node's clock tick in dev); workers
// WITHOUT one are queue-only jobs started with enqueueTask().
//
// Hourly runs at seven minutes past, not the top of the hour: that is when
// every app's hourly crons fire and when ugly.bot's D1 sheds load.
export const HOURLY = '7 * * * *';
export const DAILY = '0 10 * * *';

export const cronTasks = defineWorkers({
  // ── Scheduled ──────────────────────────────────────────────────────────
  // Hourly: queue a readerFeedBatch for every site whose next check is due.
  readerHourly: defineWorker({
    schedule: HOURLY,
    description: 'Queue feed checks for every due site, 10 sites a job',
    timeout: 60_000,
  }),

  // Daily: delete stories and pictures past 30 days (saved ones stay), then
  // fold each user's mark batches into one. Continues itself in budgeted steps.
  readerDaily: defineWorker({
    schedule: DAILY,
    description: 'Daily clean-up of old stories, pictures and mark batches',
    timeout: 60_000,
  }),

  // ── Queue-only jobs ────────────────────────────────────────────────────
  // Check up to 10 feeds, 4 at a time. One failing site never fails the job.
  readerFeedBatch: defineWorker({
    input: z.object({ siteIds: z.array(z.string()).max(50) }),
    description: 'Fetch and store new stories for a batch of sites',
    timeout: 180_000,
  }),

  // The next step of a daily clean-up that ran out of its batch budget.
  readerDailyStep: defineWorker({
    input: z.object({ round: z.number().int().min(1) }),
    description: 'Continue the daily clean-up',
    timeout: 60_000,
  }),

  // Prepare one story ahead of the reader: picture to WebP in R2, and the
  // article when readerPrepare marked it pending.
  readerPrepareStory: defineWorker({
    input: z.object({ storyId: z.string().min(1).max(400) }),
    description: 'Convert a story picture to WebP and fetch its article',
    timeout: 60_000,
  }),
});
