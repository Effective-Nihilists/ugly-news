import { lazyPage } from 'ugly-app/client';
import type { PageMap } from 'ugly-app/shared';
import type { AppPages } from '../shared/pages';

// ─── Page Map ─────────────────────────────────────────────────────────────────
// Maps every route key defined in shared/pages.ts to a lazy-loaded component.
// The `satisfies PageMap<AppPages>` ensures keys stay in sync at compile time.
//
// lazyPage(() => import('./pages/MyPage'))
//   – code-splits the page into its own chunk, loaded on first navigation
//
// For pages that need a custom loader (data fetching before render), use
// lazyPageLoader() instead and export a `loader` function from the page file.
//
// When you add a route in shared/pages.ts, add the matching entry here.
export const allPages = {
  ['']: lazyPage(() => import('./pages/HomePage')),
  ['article/:id']: lazyPage(() => import('./pages/RedirectHome')),
  ['story/:id']: lazyPage(() => import('./pages/RedirectHome')),
  ['blindspot']: lazyPage(() => import('./pages/RedirectHome')),
  ['ugly-takes']: lazyPage(() => import('./pages/RedirectHome')),
  ['ugly-take/:id']: lazyPage(() => import('./pages/RedirectHome')),
  ['podcast']: lazyPage(() => import('./pages/RedirectHome')),
  ['archive']: lazyPage(() => import('./pages/RedirectHome')),
  ['user/:userId']: lazyPage(() => import('./pages/UserPage')),
  ['search']: lazyPage(() => import('./pages/RedirectHome')),
  ['extension']: lazyPage(() => import('./pages/RedirectHome')),
  ['groups']: lazyPage(() => import('./pages/GroupsPage')),
  ['settings']: lazyPage(() => import('./pages/SettingsPage')),
  ['inbox']: lazyPage(() => import('./pages/InboxPage')),
} satisfies PageMap<AppPages>;
