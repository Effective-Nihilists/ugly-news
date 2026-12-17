import type { D1Migration } from 'ugly-app/server';

/**
 * Letters from an American was made before Substack newsletters took their
 * site from the List-Id (2026-12-17), so its site is substack.com. Points it
 * at the publication. Idempotent.
 */
export const substackSiteUrl: D1Migration = {
  name: '006_substack_site_url',
  up: async (exec) => {
    await exec.run(
      `UPDATE "readerNewsletter" SET data = json_set(data, '$.siteUrl', 'https://heathercoxrichardson.substack.com/') WHERE _id = 'n_6340741d42d40d08' AND json_extract(data, '$.siteUrl') = 'https://substack.com/'`,
    );
  },
};
