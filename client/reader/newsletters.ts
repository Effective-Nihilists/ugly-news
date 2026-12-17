// Newsletters are not in catalog.json: the server makes one per sender as
// their mail arrives. The client fetches the list once and registers it in the
// catalog, and screens that list sites re-render when it lands.
import { useEffect, useSyncExternalStore } from 'react';
import {
  newslettersVersion,
  onNewslettersChange,
  registerNewsletters,
} from '../../shared/reader/catalog';
import { useReaderApi } from './api';

let fetched: Promise<void> | null = null;

/** The catalog's newsletter version; fetches the list on first use. */
export function useNewsletters(): number {
  const api = useReaderApi();
  useEffect(() => {
    if (fetched || !api.newsletters) return;
    fetched = api.newsletters().then(
      (list) => {
        registerNewsletters(list);
      },
      (error: unknown) => {
        console.error('[reader] could not load the newsletters', error);
        fetched = null;
      },
    );
  }, [api]);
  return useSyncExternalStore(
    onNewslettersChange,
    newslettersVersion,
    newslettersVersion,
  );
}
