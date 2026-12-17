// Sites the reader just turned off or unfollowed, told to the open story list.
// The site popup and the groups page change prefs in their own components (the
// popup renders outside the app tree), so the reader listens here instead of
// sharing state with them. One tab's own UI events, not per-user server state.
import { catalog } from '../../shared/reader/catalog';
import { activeSiteIds, type Prefs } from '../../shared/reader/subscriptions';

type Listener = (siteIds: ReadonlySet<string>) => void;
const listeners = new Set<Listener>();

export function onSitesDropped(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Sites active before a prefs change and not after it. */
export function droppedSites(before: Prefs, after: Prefs): Set<string> {
  const was = activeSiteIds(before, catalog.groupById);
  const now = activeSiteIds(after, catalog.groupById);
  return new Set([...was].filter((id) => !now.has(id)));
}

export function announceDropped(siteIds: ReadonlySet<string>): void {
  if (siteIds.size === 0) return;
  for (const l of listeners) l(siteIds);
}

// Sites newly turned on (a group followed, a site added): the open feed does
// not have their stories, so the phone's Feed tab starts a fresh list.
const addedListeners = new Set<Listener>();

export function onSitesAdded(listener: Listener): () => void {
  addedListeners.add(listener);
  return () => {
    addedListeners.delete(listener);
  };
}

/** Sites active after a prefs change and not before it. */
export function addedSites(before: Prefs, after: Prefs): Set<string> {
  return droppedSites(after, before);
}

export function announceAdded(siteIds: ReadonlySet<string>): void {
  if (siteIds.size === 0) return;
  for (const l of addedListeners) l(siteIds);
}

// Any saved prefs change, for the reader's menu: its group chips and read
// tracking follow what the Follow and Settings tabs change.
type PrefsListener = (prefs: Prefs) => void;
const prefsListeners = new Set<PrefsListener>();

export function onPrefsChanged(listener: PrefsListener): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

export function announcePrefs(prefs: Prefs): void {
  for (const l of prefsListeners) l(prefs);
}

// Grouping turned on or off in Settings (saved): the open list is built the
// old way, so the reader starts a fresh one.
const regroupListeners = new Set<() => void>();

export function onRegroup(listener: () => void): () => void {
  regroupListeners.add(listener);
  return () => {
    regroupListeners.delete(listener);
  };
}

export function announceRegroup(): void {
  for (const l of regroupListeners) l();
}
