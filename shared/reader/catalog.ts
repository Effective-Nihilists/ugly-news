import { z } from 'zod';
import raw from './catalog.json';

export interface CatalogSite {
  id: string;
  name: string;
  feedUrl: string;
  siteUrl: string;
  groupIds: string[];
  comic: boolean;
  /**
   * A newsletter's address on NEWSLETTER_DOMAIN (its local part); null for a
   * feed. A newsletter has no feed to check: its issues arrive by email
   * (server/reader/newsletter.ts), and its `feedUrl` is the mailto address.
   */
  email: string | null;
}

/** The domain newsletters are sent to: `<email>@news.ugly.bot`. */
export const NEWSLETTER_DOMAIN = 'news.ugly.bot';

/** A newsletter's own address. */
export function newsletterAddress(email: string): string {
  return `${email}@${NEWSLETTER_DOMAIN}`;
}

/** A heading on the groups page, with its groups in catalog order. */
export interface CatalogSection {
  name: string;
  groupIds: string[];
}

export interface CatalogGroup {
  id: string;
  name: string;
  siteIds: string[];
}

const CatalogFileSchema = z.object({
  checked: z.string(),
  groups: z.array(
    z.object({
      section: z.string().optional(),
      name: z.string().min(1),
      sites: z.array(
        z.union([
          z.object({
            name: z.string().min(1),
            feed: z.url(),
            site: z.url().optional(),
          }),
          // A newsletter: no feed, an address, and its web site.
          z.object({
            name: z.string().min(1),
            email: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/),
            site: z.url(),
          }),
        ]),
      ),
    }),
  ),
});

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const COMICS_GROUP_ID = 'comics';

function build(): {
  groups: CatalogGroup[];
  sections: CatalogSection[];
  sites: CatalogSite[];
  siteById: Map<string, CatalogSite>;
  groupById: Map<string, CatalogGroup>;
} {
  const file = CatalogFileSchema.parse(raw);
  const sites: CatalogSite[] = [];
  const groups: CatalogGroup[] = [];
  const sections: CatalogSection[] = [];
  const siteById = new Map<string, CatalogSite>();
  const groupById = new Map<string, CatalogGroup>();
  const idByFeed = new Map<string, string>();

  for (const g of file.groups) {
    const group: CatalogGroup = {
      id: slugify(g.name),
      name: g.name,
      siteIds: [],
    };
    if (groupById.has(group.id))
      throw new Error(`catalog: duplicate group id ${group.id}`);
    groups.push(group);
    groupById.set(group.id, group);
    // A group without a section joins the one before it.
    const last = sections[sections.length - 1];
    if (!last || (g.section !== undefined && g.section !== last.name))
      sections.push({ name: g.section ?? 'Groups', groupIds: [group.id] });
    else last.groupIds.push(group.id);

    for (const s of g.sites) {
      const email = 'email' in s ? s.email : null;
      const feed =
        'email' in s ? `mailto:${newsletterAddress(s.email)}` : s.feed;
      // A site is identified by its feed url; the same feed in several groups is one site.
      const existingId = idByFeed.get(feed);
      if (existingId !== undefined) {
        const existing = siteById.get(existingId);
        if (existing && !existing.groupIds.includes(group.id)) {
          existing.groupIds.push(group.id);
          group.siteIds.push(existing.id);
        }
        continue;
      }
      let id = slugify(s.name);
      if (siteById.has(id))
        id = `${id}-${slugify(new URL(s.site ?? feed).hostname)}`;
      if (siteById.has(id))
        throw new Error(`catalog: unresolvable site id ${id}`);
      const site: CatalogSite = {
        id,
        name: s.name,
        feedUrl: feed,
        siteUrl: s.site ?? new URL(feed).origin,
        groupIds: [group.id],
        comic: false,
        email,
      };
      sites.push(site);
      siteById.set(id, site);
      idByFeed.set(feed, id);
      group.siteIds.push(id);
    }
  }
  for (const site of sites)
    site.comic = site.groupIds.includes(COMICS_GROUP_ID);
  return { groups, sections, sites, siteById, groupById };
}

export const catalog = build();
