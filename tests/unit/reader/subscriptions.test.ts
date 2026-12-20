import { describe, expect, it } from 'vitest';
import {
  BATCH_SIZES,
  DEFAULT_BATCH,
  MAX_USER_SITES,
  activeSiteIds,
  addMySite,
  applyPrefsOp,
  emptyPrefs,
  NEW_SOURCE_WINDOW_MS,
  stampSiteSince,
  type Prefs,
} from '../../../shared/reader/subscriptions';
import type { CatalogGroup } from '../../../shared/reader/catalog';

const groups = new Map<string, CatalogGroup>([
  ['tech', { id: 'tech', name: 'Tech', siteIds: ['a', 'b'] }],
  ['news', { id: 'news', name: 'News', siteIds: ['b', 'c'] }],
]);
const P = (over: Partial<Prefs> = {}): Prefs => ({ ...emptyPrefs(), ...over });
const active = (p: Prefs) => [...activeSiteIds(p, groups)].sort();

describe('subscriptions', () => {
  it('subscribing turns on every site in the group', () => {
    const p = applyPrefsOp(P(), { op: 'subscribe', groupId: 'tech' }, groups);
    expect(p.groups).toEqual(['tech']);
    expect(active(p)).toEqual(['a', 'b']);
  });

  it('a site turned off stays off after resubscribing to its group', () => {
    let p = applyPrefsOp(P(), { op: 'subscribe', groupId: 'tech' }, groups);
    p = applyPrefsOp(p, { op: 'siteOff', siteId: 'a' }, groups);
    p = applyPrefsOp(p, { op: 'unsubscribe', groupId: 'tech' }, groups);
    p = applyPrefsOp(p, { op: 'subscribe', groupId: 'tech' }, groups);
    expect(active(p)).toEqual(['b']);
  });

  it('a site later added to a subscribed group is on unless turned off', () => {
    const p = P({ groups: ['tech'], siteOff: ['b'] });
    const grown = new Map(groups);
    grown.set('tech', {
      id: 'tech',
      name: 'Tech',
      siteIds: ['a', 'b', 'z', 'y'],
    });
    const q = { ...p, siteOff: ['b', 'y'] };
    expect([...activeSiteIds(q, grown)].sort()).toEqual(['a', 'z']);
  });

  it('unsubscribing hides the group but keeps sites turned on individually or in another subscribed group', () => {
    let p = P({ groups: ['tech', 'news'], siteOn: ['q'] });
    p = applyPrefsOp(p, { op: 'unsubscribe', groupId: 'tech' }, groups);
    // a is gone; b stays via news; q stays via siteOn
    expect(active(p)).toEqual(['b', 'c', 'q']);
  });

  it('turning on a site no subscribed group contains adds it to siteOn; one already covered only leaves siteOff', () => {
    let p = P({ groups: ['tech'], siteOff: ['a'] });
    p = applyPrefsOp(p, { op: 'siteOn', siteId: 'a' }, groups);
    expect(p.siteOff).toEqual([]);
    expect(p.siteOn).toEqual([]);
    p = applyPrefsOp(p, { op: 'siteOn', siteId: 'c' }, groups);
    expect(p.siteOn).toEqual(['c']);
    expect(active(p)).toEqual(['a', 'b', 'c']);
    // idempotent, no duplicates
    p = applyPrefsOp(p, { op: 'siteOn', siteId: 'c' }, groups);
    expect(p.siteOn).toEqual(['c']);
  });

  it('onboarded flips the flag', () => {
    expect(applyPrefsOp(P(), { op: 'onboarded' }, groups).onboarded).toBe(true);
  });

  it('caps user-added sites at 100', () => {
    let p = P();
    for (let i = 0; i < MAX_USER_SITES; i++) {
      const r = addMySite(p, `u_${i}`);
      expect(r).not.toBeNull();
      p = r!;
    }
    expect(p.mySites).toHaveLength(100);
    expect(addMySite(p, 'u_extra')).toBeNull();
    // already added: allowed, no change in count
    expect(addMySite(p, 'u_3')!.mySites).toHaveLength(100);
  });

  it('adding a site removes it from siteOff', () => {
    const p = addMySite(P({ siteOff: ['u_1'] }), 'u_1')!;
    expect(p.siteOff).toEqual([]);
    expect(active(p)).toEqual(['u_1']);
  });

  it('removeMySite frees the slot and clears the site everywhere', () => {
    const p = applyPrefsOp(
      P({ mySites: ['u_1', 'u_2'], siteOn: ['u_1'], siteOff: ['u_1'] }),
      { op: 'removeMySite', siteId: 'u_1' },
      groups,
    );
    expect(p).toMatchObject({ mySites: ['u_2'], siteOn: [], siteOff: [] });
  });
});

// Owner, 2026-12-15: "When I opt-in to a new feed source, only include the
// last 24 hours of content".
describe('stampSiteSince', () => {
  const NOW = 1_000 * 24 * 3_600_000;
  const DAY_AGO = NOW - NEW_SOURCE_WINDOW_MS;

  it('a new user starts every site a day back', () => {
    expect(
      stampSiteSince(null, P({ groups: ['tech'] }), undefined, groups, NOW),
    ).toEqual({ a: DAY_AGO, b: DAY_AGO });
  });

  it('only sites that just became active get a start time', () => {
    const before = P({ groups: ['tech'] });
    const after = P({ groups: ['tech', 'news'] });
    // b was already on through tech; only c is new.
    const kept = NOW - 2 * NEW_SOURCE_WINDOW_MS;
    expect(stampSiteSince(before, after, { a: kept }, groups, NOW)).toEqual({
      a: kept,
      c: DAY_AGO,
    });
    expect(stampSiteSince(before, after, {}, groups, NOW)).toEqual({
      c: DAY_AGO,
    });
  });

  it('a site turned back on starts again from a day back', () => {
    const off = P({ groups: ['tech'], siteOff: ['a'] });
    const on = P({ groups: ['tech'] });
    const old = NOW - 10 * NEW_SOURCE_WINDOW_MS;
    expect(stampSiteSince(off, on, { a: old }, groups, NOW).a).toBe(DAY_AGO);
  });

  it('keeps earlier times, and drops ones too old to limit anything', () => {
    const p = P({ groups: ['tech'] });
    const recent = NOW - 3 * NEW_SOURCE_WINDOW_MS;
    const ancient = NOW - 40 * NEW_SOURCE_WINDOW_MS;
    expect(
      stampSiteSince(p, p, { a: recent, b: ancient }, groups, NOW),
    ).toEqual({ a: recent });
  });
});

describe('the trackRead op', () => {
  it('turns read tracking off and on; missing means on', () => {
    const p = P({});
    expect(p.trackRead).toBeUndefined();
    const off = applyPrefsOp(p, { op: 'trackRead', on: false }, groups);
    expect(off.trackRead).toBe(false);
    expect(
      applyPrefsOp(off, { op: 'trackRead', on: true }, groups).trackRead,
    ).toBe(true);
  });
});

describe('the ranking ops', () => {
  it('rankFeed and showWhy turn off and on; missing means on', () => {
    const p = P({});
    expect(p.rankFeed).toBeUndefined();
    expect(p.showWhy).toBeUndefined();
    const off = applyPrefsOp(p, { op: 'rankFeed', on: false }, groups);
    expect(off.rankFeed).toBe(false);
    expect(
      applyPrefsOp(off, { op: 'showWhy', on: false }, groups).showWhy,
    ).toBe(false);
  });

  it('batchSize sets 20, 30, 50 or 100; missing means DEFAULT_BATCH (100)', () => {
    // Owner, 2026-12-20: batches of 100.
    expect(DEFAULT_BATCH).toBe(100);
    expect(BATCH_SIZES).toEqual([20, 30, 50, 100]);
    expect(
      applyPrefsOp(P({}), { op: 'batchSize', size: 100 }, groups).batchSize,
    ).toBe(100);
    const p = applyPrefsOp(P({}), { op: 'batchSize', size: 50 }, groups);
    expect(p.batchSize).toBe(50);
  });
});
