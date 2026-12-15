import { describe, expect, it } from 'vitest';
import {
  MAX_USER_SITES,
  activeSiteIds,
  addMySite,
  applyPrefsOp,
  emptyPrefs,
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
