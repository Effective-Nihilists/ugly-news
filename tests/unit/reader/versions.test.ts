import { describe, expect, it } from 'vitest';
import type { StoryOther } from '../../../shared/reader/types';
import { emptyStories, setRead } from '../../../client/reader/storiesState';
import { versionCard, versionsOf } from '../../../client/reader/versions';
import { card } from './cards';

const other = (id: string, over: Partial<StoryOther> = {}): StoryOther => ({
  id,
  siteId: `site-${id}`,
  siteName: `Site ${id}`,
  title: `Version ${id}`,
  url: `https://example.com/${id}`,
  publishedAt: 1_700_000_000_000,
  snippet: 'snippet',
  read: false,
  ...over,
});

describe('versions of a grouped story', () => {
  const lead = card('a', { others: [other('b'), other('c', { read: true })] });

  it('lists the card first, then the other sites', () => {
    expect(versionsOf(lead).map((v) => [v.id, v.read])).toEqual([
      ['a', false],
      ['b', false],
      ['c', true],
    ]);
    expect(versionsOf(card('x'))).toHaveLength(1);
  });

  it('builds a provisional card for another version, then uses its full story', () => {
    const before = versionCard(lead, 'b', undefined, {})!;
    expect(before).toMatchObject({
      id: 'b',
      siteName: 'Site b',
      title: 'Version b',
      image: null,
      saved: false,
      others: [],
    });
    const full = {
      ...card('b', { siteName: 'Site b', saved: true }),
      html: '<p>x</p>',
      previewOnly: false,
    };
    expect(versionCard(lead, 'b', full, {})!.saved).toBe(true);
    // A save from the reader view wins over the loaded state.
    expect(versionCard(lead, 'b', full, { b: false })!.saved).toBe(false);
    expect(versionCard(lead, 'zzz', undefined, {})).toBeNull();
  });

  it('a read mark on a version shows on its card without counting as a card read', () => {
    const s = { ...emptyStories('k'), list: [lead], unreadCount: 1 };
    const after = setRead(s, ['b'], true);
    expect(after.list[0]!.others.map((o) => o.read)).toEqual([true, true]);
    expect(after.list[0]!.read).toBe(false);
    expect(after.unreadCount).toBe(1);
  });
});
