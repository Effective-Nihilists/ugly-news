import type { D1Migration } from 'ugly-app/server';

/**
 * Restart the backlog drain. The chain 001 started was killed part-way (one
 * unbounded-by-CPU invocation; see DEFAULT_MAX_BATCHES in retention.ts): the
 * bot threads, clusters and raw articles were cleared, the ~59k files past
 * 90 days were not. Steps are now batch-capped, so this chain completes.
 */
export const newsRetentionResume: D1Migration = {
  name: '003_news_retention_resume',
  // The pruneOldNewsStep worker was removed with the old news app, so this
  // is a no-op. The migration stays registered so its name remains recorded.
  up: () => Promise.resolve(),
};
