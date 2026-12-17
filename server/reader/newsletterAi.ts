// The reader's one text-model call: reading a newsletter email
// (newsletterRead.ts). Owner-billed: inbound email has no signed-in user.
import { createTextGen } from 'ugly-app/server/adapter/workers';

/** Cheap and good at following a JSON format. */
export const NEWSLETTER_MODEL = 'claude_haiku_5_5';

export type ReadEmail = (system: string, user: string) => Promise<string>;

export const readEmailWithAi: ReadEmail = (system, user) =>
  createTextGen('newsletter-inbox').generate(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { model: NEWSLETTER_MODEL, maxTokens: 6000, temperature: 0 },
  );
