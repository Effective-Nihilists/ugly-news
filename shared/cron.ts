import { defineWorkers } from 'ugly-app/shared';

// Hourly and daily Cloudflare Cron Triggers for the reader's workers. Workers
// WITH a `schedule` run on cron (and Node's clock tick in dev); workers
// WITHOUT one are queue-only jobs started with enqueueTask().
//
// Hourly runs at seven minutes past, not the top of the hour: that is when
// every app's hourly crons fire and when ugly.bot's D1 sheds load.
export const HOURLY = '7 * * * *';
export const DAILY = '0 10 * * *';

// Empty until the reader's feed workers land.
export const cronTasks = defineWorkers({});
