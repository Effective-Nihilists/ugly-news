import type { D1Migration } from 'ugly-app/server';
import { newsRetentionBacklog } from './001_news_retention_backlog';
import { newsIndexCleanup } from './002_news_index_cleanup';
import { newsRetentionResume } from './003_news_retention_resume';
import { newsRetentionResumeFiles } from './004_news_retention_resume_files';
import { newsletterWelcomeStory } from './005_newsletter_welcome_story';
import { substackSiteUrl } from './006_substack_site_url';

/** Every D1 migration this app ships, in run order (run once each by /_init). */
export const d1Migrations: readonly D1Migration[] = [
  newsRetentionBacklog,
  newsIndexCleanup,
  newsRetentionResume,
  newsRetentionResumeFiles,
  newsletterWelcomeStory,
  substackSiteUrl,
];
