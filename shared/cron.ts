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
  // Hourly: start a chain of readerFeedBatch jobs over every site whose next
  // check is due. One batch is queued at a time, so the hour's feed checks
  // hold at most one queue consumer and preparation jobs start at once.
  readerHourly: defineWorker({
    schedule: HOURLY,
    description:
      'Start the chain of feed checks for every due site, 10 sites a job',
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
  // `rest` is the rest of the hour's chain: the job queues the next batch of it
  // when it finishes.
  readerFeedBatch: defineWorker({
    input: z.object({
      siteIds: z.array(z.string()).max(50),
      rest: z.array(z.string()).max(2000).optional(),
    }),
    description: 'Fetch and store new stories for a batch of sites',
    timeout: 180_000,
  }),

  // Group the stories imported since the last pass (the same event from
  // several sites). Queued by the last feed batch of the hour; queues itself
  // again while stories are waiting.
  readerClusterPass: defineWorker({
    input: z.object({ round: z.number().int().min(1).optional() }),
    description: 'Group new stories about the same event from several sites',
    timeout: 120_000,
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

  // The stories of one readerPrepare call, prepared side by side. (The
  // one-story job above stays for messages queued before this one existed.)
  readerPrepareStories: defineWorker({
    input: z.object({
      storyIds: z.array(z.string().min(1).max(400)).min(1).max(12),
    }),
    description: 'Prepare the stories of one readerPrepare call together',
    timeout: 60_000,
  }),
});
