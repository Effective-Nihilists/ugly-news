// @vitest-environment jsdom
// Owner, 2026-12-20: no article count in the bubbles.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Filters, type FilterModel } from '../../../client/reader/Landing';

const noop = (): void => undefined;

function model(unreadCount: number | null): FilterModel {
  return {
    signedIn: true,
    filter: 'unread',
    selected: [],
    groups: [{ id: 'comics', name: 'Comics' }],
    unreadCount,
    done: false,
    setFilter: noop,
    toggleGroup: noop,
    clearGroups: noop,
    signIn: noop,
    openGroups: noop,
    openSettings: noop,
    trackRead: true,
    setTrackRead: noop,
    markAllRead: () => Promise.resolve(),
  } as FilterModel;
}

describe('filter bubbles', () => {
  it('the Unread bubble shows no count', () => {
    const html = renderToStaticMarkup(
      createElement(Filters, { model: model(523) }),
    );
    expect(html).toContain('Unread');
    expect(html).not.toContain('523');
  });
});
