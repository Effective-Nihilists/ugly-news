// Whether cards say why a ranked list shows them (pref `showWhy`, missing
// means yes). A tiny store, so the page cells read it without threading a
// prop through every layout.
import { useSyncExternalStore } from 'react';

let on = true;
const listeners = new Set<() => void>();

export function setShowWhy(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const l of listeners) l();
}

export function useShowWhy(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => on,
  );
}
