/**
 * Who may read what through the framework's generic data routes
 * (`storeGetDoc` / `storeGetDocs` / `storeGetQuery` over HTTP and the socket,
 * and live `trackDoc` / `trackDocs` subscriptions).
 *
 * Without an app guard those routes served every collection to any signed-in
 * account: reading history, saves, reactions, follows, prefs, email prefs and
 * `readerInboxMail` (raw newsletter HTML, which can carry subscriber-specific
 * links). The reader client reads nothing generically; every read is a named
 * endpoint scoped to the caller.
 *
 * Only the published content collections that are already `public: true`
 * (`newsFeed`, `newsSource`, `newsCluster`, `file`, `newsPodcast`) stay
 * readable, as before. Every other app collection is refused. Framework
 * collections fall through to the framework's own rules.
 */
import type { ReadAccessInput } from 'ugly-app/server';
import { collections } from '../shared/collections';

export const PUBLIC_CONTENT: ReadonlySet<string> = new Set([
  'newsFeed',
  'newsSource',
  'newsCluster',
  'file',
  'newsPodcast',
]);

export const newsReadGuard = ({ collection }: ReadAccessInput): boolean =>
  !(collection in collections) || PUBLIC_CONTENT.has(collection);
