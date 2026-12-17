import { describe, expect, it } from 'vitest';
import { catalog } from '../../../shared/reader/catalog';

// Feeds that are verified to answer only over plain http (https refused on 2026-12-14).
const HTTP_ONLY_ALLOWLIST = new Set(['scientific-american']);

describe('catalog', () => {
  it('has 732 sites (6 of them newsletters) in 63 groups', () => {
    expect(catalog.sites).toHaveLength(732);
    expect(catalog.sites.filter((s) => s.email)).toHaveLength(6);
    expect(catalog.groups).toHaveLength(63);
  });

  it('has the six sites the owner named', () => {
    for (const id of [
      'boing-boing',
      'politico',
      'uncrate',
      'the-daily-wtf',
      'cool-material',
      'xkcd',
    ])
      expect(catalog.siteById.get(id)).toBeDefined();
  });

  it('uses Uncrate feedburner and Politico rss.politico.com', () => {
    expect(catalog.siteById.get('uncrate')?.feedUrl).toBe(
      'https://feeds.feedburner.com/uncrate',
    );
    expect(catalog.siteById.get('politico')?.feedUrl).toMatch(
      /^https:\/\/rss\.politico\.com\//,
    );
  });

  it('has unique site ids, unique group ids and unique feed urls', () => {
    expect(new Set(catalog.sites.map((s) => s.id)).size).toBe(
      catalog.sites.length,
    );
    expect(new Set(catalog.groups.map((g) => g.id)).size).toBe(
      catalog.groups.length,
    );
    expect(new Set(catalog.sites.map((s) => s.feedUrl)).size).toBe(
      catalog.sites.length,
    );
  });

  it('uses slug ids', () => {
    for (const x of [...catalog.sites, ...catalog.groups])
      expect(x.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('only https feed urls (except the commented allowlist)', () => {
    for (const s of catalog.sites) {
      if (HTTP_ONLY_ALLOWLIST.has(s.id)) continue;
      if (s.email) {
        expect(s.feedUrl, s.id).toBe(`mailto:${s.email}@news.ugly.bot`);
        continue;
      }
      expect(s.feedUrl, s.id).toMatch(/^https:\/\//);
    }
  });

  it('has valid site urls', () => {
    for (const s of catalog.sites)
      expect(() => new URL(s.siteUrl), s.id).not.toThrow();
  });

  it('lists every site in at least one group and every id resolves', () => {
    for (const s of catalog.sites) {
      expect(s.groupIds.length, s.id).toBeGreaterThan(0);
      for (const gid of s.groupIds)
        expect(catalog.groupById.get(gid)?.siteIds).toContain(s.id);
    }
    for (const g of catalog.groups) {
      for (const sid of g.siteIds)
        expect(catalog.siteById.get(sid)?.groupIds).toContain(g.id);
    }
  });

  it('marks xkcd as a comic and only Comics sites as comics', () => {
    expect(catalog.siteById.get('xkcd')?.comic).toBe(true);
    for (const s of catalog.sites)
      expect(s.comic, s.id).toBe(s.groupIds.includes('comics'));
  });

  it('puts every group in one section, in catalog order', () => {
    expect(catalog.sections.map((s) => s.name)).toEqual([
      'News',
      'Places',
      'Tech and science',
      'Culture',
      'Style and things',
      'Life',
      'Sports',
    ]);
    expect(catalog.sections.flatMap((s) => s.groupIds)).toEqual(
      catalog.groups.map((g) => g.id),
    );
  });
});
