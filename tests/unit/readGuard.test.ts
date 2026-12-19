import { describe, expect, it } from 'vitest';
import type { ReadAccessInput } from 'ugly-app/server';
import { collections } from '../../shared/collections';
import { newsReadGuard, PUBLIC_CONTENT } from '../../server/readGuard';

const read = (input: Partial<ReadAccessInput>): boolean =>
  newsReadGuard({
    userId: 'alice',
    collection: 'userNewsRead',
    operation: 'docs',
    ...input,
  });

const PRIVATE = Object.keys(collections).filter((c) => !PUBLIC_CONTENT.has(c));

describe('ugly-news read guard', () => {
  it('keeps the public content collections public', () => {
    for (const c of PUBLIC_CONTENT) {
      expect(c in collections).toBe(true);
      expect(
        (collections as Record<string, { meta: { public: boolean } }>)[c]!.meta
          .public,
      ).toBe(true);
      expect(read({ collection: c, userId: null, operation: 'query' })).toBe(
        true,
      );
    }
  });

  it('refuses every private collection, even scoped to the caller', () => {
    expect(PRIVATE).toContain('readerInboxMail');
    expect(PRIVATE).toContain('userNewsEmailPref');
    for (const c of PRIVATE) {
      expect(read({ collection: c, filter: {} })).toBe(false);
      expect(read({ collection: c, filter: { userId: 'alice' } })).toBe(false);
      expect(read({ collection: c, operation: 'doc', id: 'alice' })).toBe(
        false,
      );
      expect(read({ collection: c, operation: 'query', query: [] })).toBe(
        false,
      );
    }
  });

  it('every collection marked public is in the allow list', () => {
    for (const [name, def] of Object.entries(
      collections as Record<string, { meta: { public: boolean } }>,
    )) {
      if (def.meta.public) expect(PUBLIC_CONTENT.has(name)).toBe(true);
    }
  });

  it('leaves framework collections to the framework rules', () => {
    expect(
      read({ collection: 'debugLogSession', operation: 'doc', id: 'alice' }),
    ).toBe(true);
  });
});
