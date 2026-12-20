import { describe, expect, it } from 'vitest';
import { isLeadPicture, pictureKey } from '../../../shared/reader/leadPicture';

describe('pictureKey', () => {
  it('matches the Geeks are Sexy comic through the Jetpack proxy and its sizes', () => {
    const feed =
      'https://i0.wp.com/www.geeksaresexy.net/wp-content/uploads/2023/06/death.jpg?resize=640%2C640&#038;ssl=1';
    const lead =
      'https://i0.wp.com/www.geeksaresexy.net/wp-content/uploads/2023/06/death.jpg?resize=640%2C640&ssl=1';
    expect(isLeadPicture(feed, [null, lead])).toBe(true);
    expect(
      isLeadPicture(
        'https://www.geeksaresexy.net/wp-content/uploads/2023/06/death-300x300.jpg',
        [lead],
      ),
    ).toBe(true);
  });

  it('keeps different pictures apart', () => {
    expect(
      isLeadPicture('https://a.com/2024/01/image.jpg', [
        'https://a.com/2024/02/image.jpg',
      ]),
    ).toBe(false);
    expect(
      isLeadPicture('https://a.com/u/one.png', ['https://a.com/u/two.png']),
    ).toBe(false);
  });

  it('gives no key to addresses without a file', () => {
    expect(pictureKey(null)).toBeNull();
    expect(pictureKey('not a url')).toBeNull();
    expect(pictureKey('https://cdn.example.com/img/12345')).toBeNull();
    expect(
      isLeadPicture('https://cdn.example.com/img/12345', [
        'https://cdn.example.com/img/12345',
      ]),
    ).toBe(false);
  });

  it('ignores case and query', () => {
    expect(pictureKey('https://x.com/a/B.JPG?w=1')).toBe('a/b.jpg');
    expect(pictureKey('https://x.com/a/%5Bx%5D.jpg')).toBe('a/[x].jpg');
  });
});
