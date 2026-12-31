import { expect, it } from 'vitest';
import type { SavedItem } from '$lib/types';
import { countUrlSavesThisMonth } from './usage';

// The server's own count (backend/src/routes/saved.ts) leaves imports out.
it('counts this month’s saves by link, not imports or saves from feeds', () => {
  const now = new Date().toISOString();
  const save = (over: Partial<SavedItem>) =>
    ({ source: 'url', savedAt: now, ...over }) as SavedItem;
  expect(
    countUrlSavesThisMonth([
      save({}),
      save({ importedFrom: null }),
      save({ importedFrom: 'pocket' }),
      save({ source: 'feed' }),
      save({ savedAt: '2020-01-01T00:00:00.000Z' }),
    ])
  ).toBe(2);
});
