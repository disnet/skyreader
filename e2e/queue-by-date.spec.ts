import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle } from './seed';

const DAY = 24 * 60 * 60 * 1000;

// The Queue's inbox is divided by when each piece was saved, and a piece that's
// been started says how much is left.
test.describe('Queue by date', () => {
  test('headings follow when each was saved, in the inbox only', async ({
    authedPage,
    testUser,
  }) => {
    const now = Date.now();
    for (const [title, days] of [
      ['Saved just now', 0],
      ['Saved the day before', 1],
      ['Also the day before', 1.0001],
      ['Saved in the autumn', 100],
    ] as const) {
      await seedSavedArticle(testUser, {
        url: `https://example.com/${encodeURIComponent(title)}`,
        title,
        savedAt: now - days * DAY,
      });
    }

    const archived = 'https://example.com/archived';
    await seedSavedArticle(testUser, { url: archived, title: 'Read and put away' });
    await seedItemLabel(testUser, { itemKey: archived, itemType: 'saved', label: 'archived' });

    await authedPage.goto('/saved');
    const headings = authedPage.locator('.bookmark-list h2');
    await expect(headings).toHaveText(['Today', '1 day ago', '3 months ago'], { timeout: 15_000 });

    // Oldest first is still by date.
    await authedPage.getByRole('button', { name: 'Showing Inbox, newest first' }).click();
    await authedPage.getByRole('button', { name: 'Oldest first', exact: true }).click();
    await expect(headings).toHaveText(['3 months ago', '1 day ago', 'Today']);

    // The archive isn't something to work through, so it stays one list.
    await authedPage.getByRole('button', { name: 'Showing Inbox, oldest first' }).click();
    await authedPage.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(authedPage.getByText('Read and put away')).toBeVisible();
    await expect(headings).toHaveCount(0);
  });

  test('a started piece says how much is left', async ({ authedPage, testUser }) => {
    const url = 'https://example.com/started';
    await seedSavedArticle(testUser, { url, title: 'A started piece', wordCount: 4000 });
    await seedSavedArticle(testUser, {
      url: 'https://example.com/unopened',
      title: 'An unopened piece',
      wordCount: 4000,
    });
    await seedItemLabel(testUser, {
      itemKey: url,
      itemType: 'saved',
      label: 'readProgress',
      props: JSON.stringify({ paragraphIndex: 4, totalParagraphs: 20, lastReadAt: Date.now() }),
    });

    await authedPage.goto('/saved');
    const row = (name: string) => authedPage.locator('.bookmark-card').filter({ hasText: name });
    await expect(row('A started piece')).toContainText('15 min left', { timeout: 15_000 });
    await expect(row('An unopened piece')).toContainText('20 min');
    await expect(row('An unopened piece')).not.toContainText('left');
  });
});
