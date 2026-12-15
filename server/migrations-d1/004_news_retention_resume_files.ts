import type { D1Migration } from 'ugly-app/server';

/**
 * Restart the drain for the file sweep. The chain 003 started failed on its
 * first file batch: Vectorize rejects a delete of more than 100 ids ("code =
 * 40007 ... max id count is 100, got 200"), so the queue retried and dropped
 * it. Vector deletes are now chunked to 100.
 */
export const newsRetentionResumeFiles: D1Migration = {
  name: '004_news_retention_resume_files',
  // The pruneOldNewsStep worker was removed with the old news app, so this
  // is a no-op. The migration stays registered so its name remains recorded.
  up: () => Promise.resolve(),
};
