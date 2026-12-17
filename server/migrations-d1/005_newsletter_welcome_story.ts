import type { D1Migration } from 'ugly-app/server';

/**
 * Removes the one welcome email filed as a story before newsletter mail was
 * read for news (2026-12-17): Superhuman's "Your free resources (and a
 * 60-second setup)". Matched by its site and title, so nothing else goes.
 * Idempotent: a second run deletes nothing.
 */
export const newsletterWelcomeStory: D1Migration = {
  name: '005_newsletter_welcome_story',
  up: async (exec) => {
    await exec.run(
      `DELETE FROM "readerStory" WHERE json_extract(data,'$.siteId') = 'n_97cf231e80b1bdfa' AND json_extract(data,'$.title') = 'Your free resources (and a 60-second setup)'`,
    );
  },
};
