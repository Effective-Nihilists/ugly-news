// Reading a newsletter email with AI: is it news, and which separate stories
// does it hold? The one place the reader uses a text model (owner,
// 2026-12-17: "AI for newsletters only"); the model call itself is in
// newsletterAi.ts so this file stays testable without it.
//
// The model sees the email as plain text with its links and pictures replaced
// by short ids ([text](L3), [image I2]), so it never copies a URL, and it
// answers with JSON that is checked here. It copies each story's words from
// the email; it does not write its own.
import { z } from 'zod';
import { usableImage } from './parseFeed';
import { loadFragment } from './sanitize';

/** The longest email text sent to the model (characters). */
const MAX_TEXT = 60_000;
/** The most stories one email becomes. */
export const MAX_STORIES = 12;
/** A picture narrower than this (when its width is given) is a logo or an icon. */
const MIN_PICTURE_WIDTH = 300;

export interface EmailDigest {
  /** The email as text, links as [text](L<n>), pictures as [image I<n>]. */
  text: string;
  links: string[];
  images: string[];
}

const BLOCKS =
  'p,div,tr,li,h1,h2,h3,h4,h5,h6,br,table,blockquote,section,article,header,footer,hr';

/** The email as compact text for the model, with its links and pictures by id. */
export function digestEmail(
  html: string | null,
  text: string | null,
): EmailDigest {
  const links: string[] = [];
  const images: string[] = [];
  const linkId = (href: string): string => {
    let i = links.indexOf(href);
    if (i < 0) i = links.push(href) - 1;
    return `L${i + 1}`;
  };
  if (!html) {
    const body = (text ?? '').replace(
      /https?:\/\/[^\s<>"')\]]+/g,
      (u) => `(${linkId(u)})`,
    );
    return { text: tidy(body), links, images };
  }
  const $ = loadFragment(html);
  $('style,script,head,title,meta').remove();
  $('img').each((_, el) => {
    const img = $(el);
    const width = Number(el.attribs.width ?? '');
    const height = Number(el.attribs.height ?? '');
    const tiny =
      (Number.isFinite(width) && width > 0 && width < MIN_PICTURE_WIDTH) ||
      (Number.isFinite(height) && height > 0 && height < 60);
    const url = tiny
      ? null
      : usableImage(
          el.attribs.src,
          'https://news.ugly.bot/',
          el.attribs.width,
          el.attribs.height,
        );
    if (!url) {
      img.remove();
      return;
    }
    images.push(url);
    img.replaceWith(` [image I${images.length}] `);
  });
  $('a').each((_, el) => {
    const a = $(el);
    const href = el.attribs.href?.trim() ?? '';
    const label = a.text().replace(/\s+/g, ' ').trim();
    if (!/^https?:\/\//i.test(href)) {
      a.replaceWith(label);
      return;
    }
    a.replaceWith(`[${label || 'link'}](${linkId(href)})`);
  });
  $(BLOCKS).each((_, el) => {
    $(el).append('\n');
  });
  return { text: tidy($.root().text()), links, images };
}

function tidy(s: string): string {
  const lines = s
    .replace(/\u00a0|\u200c|\u200b|\u034f|\u00ad/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim());
  const out: string[] = [];
  for (const l of lines) {
    if (!l && !out[out.length - 1]) continue;
    out.push(l);
  }
  return out.join('\n').trim().slice(0, MAX_TEXT);
}

export const READ_SYSTEM = `You read one email that arrived in a news reader's newsletter inbox and decide what the reader should show from it.

The email is given as plain text. Its links appear as [link text](L<n>) and its pictures as [image I<n>].

Answer with JSON only, no other text:
{"kind": "news" | "sign-up" | "other", "stories": [{"title": string, "text": string, "link": "L<n>" | null, "image": "I<n>" | null}]}

kind:
- "sign-up": the email asks the reader to confirm or verify a subscription.
- "other": not news. Welcome and onboarding mail, "your free resources", getting-started tips, account, billing and receipts, surveys, event invitations, housekeeping, and emails that are only an ad or a promotion.
- "news": reporting, analysis or commentary on current events or on the newsletter's subject.

For "sign-up" and "other", stories is [].

For "news", list each separate news item as its own story, in the email's order, at most ${MAX_STORIES}. A single essay, or an issue about one topic, is one story. Leave out sponsor and advertising blocks, job listings, referral and share asks, polls, quizzes, memes, greetings, sign-offs, and bare link lists whose items have no sentence of their own.
- title: the item's own headline, as written in the email. If it has none, a plain, short headline taken from its first sentence.
- text: the item's own words, copied from the email exactly, 1 to 3 short paragraphs and at most 700 characters, paragraphs separated by a blank line. Do not add facts, opinions or words of your own. Leave out the [..](L<n>) and [image ..] markers.
- link: the id of the link to the full article or source the item is about (not share, sponsor, subscribe or newsletter links), or null.
- image: the id of the picture that belongs to the item, or null.`;

const ReadSchema = z.object({
  kind: z.enum(['news', 'sign-up', 'other']),
  stories: z
    .array(
      z.object({
        title: z.string(),
        text: z.string(),
        link: z.string().nullable().optional(),
        image: z.string().nullable().optional(),
      }),
    )
    .default([]),
});

export interface ReadStory {
  title: string;
  /** Paragraphs of the email's own words. */
  paragraphs: string[];
  url: string | null;
  imageUrl: string | null;
}

export type IssueReading =
  | { kind: 'news'; stories: ReadStory[] }
  | { kind: 'sign-up' }
  | { kind: 'other' };

function byId(
  list: string[],
  id: string | null | undefined,
  prefix: string,
): string | null {
  const m = id?.trim().match(new RegExp(`^${prefix}(\\d+)$`));
  return m ? (list[Number(m[1]) - 1] ?? null) : null;
}

/** The model's answer, checked; null when it is not the JSON asked for. */
export function parseReading(
  raw: string,
  digest: EmailDigest,
): IssueReading | null {
  const unfenced = raw.replace(/```(?:json)?/g, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let json: unknown;
  try {
    json = JSON.parse(unfenced.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = ReadSchema.safeParse(json);
  if (!parsed.success) return null;
  const { kind, stories } = parsed.data;
  if (kind === 'sign-up') return { kind };
  if (kind === 'other') return { kind };
  const out: ReadStory[] = [];
  for (const s of stories.slice(0, MAX_STORIES)) {
    const title = s.title.replace(/\s+/g, ' ').trim().slice(0, 300);
    const paragraphs = s.text
      .replace(/\[([^\]]*)\]\(L\d+\)/g, '$1')
      .replace(/\[image I\d+\]/g, '')
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!title || paragraphs.length === 0) continue;
    out.push({
      title,
      paragraphs,
      url: byId(digest.links, s.link, 'L'),
      imageUrl: byId(digest.images, s.image, 'I'),
    });
  }
  return { kind: 'news', stories: out };
}

/** The user message: who sent it, the subject, and the email's text. */
export function readPrompt(
  mail: { fromName: string | null; from: string; subject: string },
  digest: EmailDigest,
): string {
  return `From: ${mail.fromName ? `${mail.fromName} <${mail.from}>` : mail.from}\nSubject: ${mail.subject}\n\n${digest.text}`;
}
