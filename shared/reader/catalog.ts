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
   * The inbox address's local part for a newsletter; null for a feed. A
   * newsletter has no feed to check: its issues arrive by email
   * (server/reader/newsletter.ts). Newsletters are not in catalog.json: they
   * are made as their mail arrives and registered at run time
   * (`registerNewsletters`).
   */
  email: string | null;
}

/** Every newsletter is sent to this one address (owner, 2026-12-17). */
export const NEWSLETTER_INBOX = 'inbox';
export const NEWSLETTER_DOMAIN = 'news.ugly.bot';
export const NEWSLETTER_ADDRESS = `${NEWSLETTER_INBOX}@${NEWSLETTER_DOMAIN}`;
/** The built-in group every newsletter is in. */
export const NEWSLETTERS_GROUP_ID = 'newsletters';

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
        z.object({
          name: z.string().min(1),
          feed: z.url(),
          site: z.url().optional(),
        }),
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
      const feed = s.feed;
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
        email: null,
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

// ─── Newsletters, registered at run time ────────────────────────────────────

/** A newsletter as the server stores it (readerNewsletter) and sends it. */
export interface NewsletterSite {
  id: string;
  name: string;
  siteUrl: string;
}

let newsletterVersion = 0;
const newsletterListeners = new Set<() => void>();

/**
 * Adds newsletters (or renames them) in the catalog's maps and the
 * Newsletters group, so every lookup by site id works for them as for a
 * built-in site. Returns whether anything changed.
 */
export function registerNewsletters(list: readonly NewsletterSite[]): boolean {
  const group = catalog.groupById.get(NEWSLETTERS_GROUP_ID);
  if (!group) throw new Error('catalog: no Newsletters group');
  let changed = false;
  for (const n of list) {
    const known = catalog.siteById.get(n.id);
    if (known) {
      if (known.name !== n.name || known.siteUrl !== n.siteUrl) {
        known.name = n.name;
        known.siteUrl = n.siteUrl;
        changed = true;
      }
      continue;
    }
    const site: CatalogSite = {
      id: n.id,
      name: n.name,
      feedUrl: `mailto:${NEWSLETTER_ADDRESS}?site=${n.id}`,
      siteUrl: n.siteUrl,
      groupIds: [NEWSLETTERS_GROUP_ID],
      comic: false,
      email: NEWSLETTER_INBOX,
    };
    catalog.sites.push(site);
    catalog.siteById.set(site.id, site);
    group.siteIds.push(site.id);
    changed = true;
  }
  if (changed) {
    group.siteIds.sort((a, b) =>
      (catalog.siteById.get(a)?.name ?? a).localeCompare(
        catalog.siteById.get(b)?.name ?? b,
      ),
    );
    newsletterVersion++;
    for (const fn of newsletterListeners) fn();
  }
  return changed;
}

/** Bumps whenever registerNewsletters changes the catalog (for React). */
export function newslettersVersion(): number {
  return newsletterVersion;
}

export function onNewslettersChange(fn: () => void): () => void {
  newsletterListeners.add(fn);
  return () => newsletterListeners.delete(fn);
}
