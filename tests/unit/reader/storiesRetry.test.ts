import { expect, it, vi } from 'vitest';
import { createReaderApi } from '../../../client/reader/api';

const input = {
  filter: 'unread' as const,
  groupIds: ['news'],
  batch: 2,
  exclude: ['one'],
};
const result = {
  stories: [],
  nextCursor: null,
  unreadCount: 0,
  ranked: false,
  more: false,
};

it('retries the same story batch after a request timeout', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('Timeout: request'))
    .mockResolvedValue(result);
  await expect(createReaderApi(send).stories(input)).resolves.toEqual(result);
  expect(send.mock.calls).toEqual([
    ['readerStories', input],
    ['readerStories', input],
  ]);
});

it('stops after one retry and never replays writes or denied reads', async () => {
  const send = vi.fn().mockRejectedValue(new Error('Timeout: request'));
  const api = createReaderApi(send);
  await expect(api.stories(input)).rejects.toThrow('Timeout');
  expect(send).toHaveBeenCalledTimes(2);
  await expect(api.save('one', true)).rejects.toThrow('Timeout');
  expect(send).toHaveBeenCalledTimes(3);
  send.mockRejectedValue(new Error('forbidden'));
  await expect(api.stories(input)).rejects.toThrow('forbidden');
  expect(send).toHaveBeenCalledTimes(4);
});
