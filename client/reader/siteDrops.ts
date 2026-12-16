// Sites the reader just turned off or unfollowed, told to the open story list.
// The site popup and the groups page change prefs in their own components (the
// popup renders outside the app tree), so the reader listens here instead of
// sharing state with them. One tab's own UI events, not per-user server state.
import { catalog } from '../../shared/reader/catalog';
import {
  activeSiteIds,
  type Prefs,
} from '../../shared/reader/subscriptions';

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
