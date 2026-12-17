import { definePage, definePages } from 'ugly-app/shared';

// ─── Pages ────────────────────────────────────────────────────────────────────
// Define every route your app supports here. Each key is a URL path segment.
//
// definePage<Params>(options)
//   Params  – TypeScript type for URL params (path + query string)
//   auth    – require authentication? (default: true)
//
// Path params use Express-style syntax:  'user/:userId'
// Query params are declared in the type but not the key: definePage<{ q?: string }>
//
// After adding a page here, map it to a component in client/allPages.ts.
// Navigate to it from anywhere via: useRouter().push('route-key', params)
export const pages = definePages({
  '': definePage<{}>({ auth: false }),
  'article/:id': definePage<{ id: string }>({ auth: false }),
  'story/:id': definePage<{ id: string }>({ auth: false }),
  'blindspot': definePage<{}>({ auth: false }),
  'ugly-takes': definePage<{}>({ auth: false }),
  'ugly-take/:id': definePage<{ id: string }>({ auth: false }),
  'podcast': definePage<{}>({ auth: false }),
  'archive': definePage<{ q?: string; tab?: string }>({ auth: false }),
  'user/:userId': definePage<{ userId: string }>(),
  'search': definePage<{ q?: string }>({ auth: false }),
  'extension': definePage<{}>({ auth: false }),
  // Browsable signed out; subscribing and the other changes ask to sign in.
  'groups': definePage<{}>({ auth: false }),
  'settings': definePage<{}>({ auth: false }),
  // The newsletter inbox's newest emails; the owner only.
  'inbox': definePage<{}>(),
});

export type AppPages = typeof pages;
