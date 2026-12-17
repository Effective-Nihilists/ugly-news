import { describe, expect, it } from 'vitest';
import { textPageLines } from '../../../client/reader/DesktopPages';
import { bigCount, type FilterModel } from '../../../client/reader/Landing';
import { ageText, pictureMode } from '../../../client/reader/storyCard';
import type { StoryCard } from '../../../shared/reader/types';
import { card } from './cards';

const pictured = (over: Partial<StoryCard> = {}): StoryCard =>
  card('s1', {
    image: { src: 'https://example.com/a.webp', w: 10, h: 10 },
    imageState: 'ready',
    layout: 'visual',
    ...over,
  });

describe('pictureMode', () => {
  it('shows a ready picture', () => {
    expect(pictureMode(pictured(), false)).toBe('picture');
  });
  it('shows the cobalt headline while the picture is pending', () => {
    expect(pictureMode(pictured({ imageState: 'pending' }), false)).toBe(
      'pending',
    );
  });
  it('uses the text layout for a failed, missing or broken picture', () => {
    expect(pictureMode(pictured({ imageState: 'failed' }), false)).toBe('none');
    expect(
      pictureMode(pictured({ image: null, imageState: 'none' }), false),
    ).toBe('none');
    expect(pictureMode(pictured(), true)).toBe('none');
  });
});

describe('ageText', () => {
  const now = 10 * 86_400_000;
  it('reads in plain words', () => {
    expect(ageText(now - 10_000, now)).toBe('just now');
    expect(ageText(now - 60_000, now)).toBe('1 minute ago');
    expect(ageText(now - 5 * 60_000, now)).toBe('5 minutes ago');
    expect(ageText(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(ageText(now - 2 * 86_400_000, now)).toBe('2 days ago');
  });
});

describe('bigCount', () => {
  const model = (over: Partial<FilterModel>): FilterModel => ({
    signedIn: true,
    filter: 'unread',
    groups: [],
    selected: [],
    unreadCount: 12,
    listLength: 0,
    done: false,
    setFilter: () => undefined,
    toggleGroup: () => undefined,
    clearGroups: () => undefined,
    signIn: () => undefined,
    openGroups: () => undefined,
    openSettings: () => undefined,
    ...over,
  });
  it('counts unread stories, capped at 999+', () => {
    expect(bigCount(model({}))).toEqual({ n: '12', label: 'stories to read' });
    expect(bigCount(model({ unreadCount: 1 })).label).toBe('story to read');
    expect(bigCount(model({ unreadCount: 1000 })).n).toBe('999+');
  });
  it('counts the loaded list for Read and Saved', () => {
    expect(bigCount(model({ filter: 'read', listLength: 40 }))).toEqual({
      n: '40+',
      label: 'already read',
    });
    expect(
      bigCount(model({ filter: 'saved', listLength: 3, done: true })),
    ).toEqual({ n: '3', label: 'saved' });
  });
});

describe('a phone page of four text stories', () => {
  it('shows six snippet lines on a tall phone, fewer on a short one', () => {
    expect(textPageLines(844)).toBe(6);
    expect(textPageLines(932)).toBe(6);
    expect(textPageLines(740)).toBe(4);
    expect(textPageLines(667)).toBe(3);
    // On its side.
    expect(textPageLines(390)).toBe(1);
  });
});
