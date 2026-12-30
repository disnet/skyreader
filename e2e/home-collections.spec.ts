import { test, expect } from './fixtures';
import { seedSavedArticle, seedShelfCollection } from './seed';

// Each pinned Shelf collection gets its own lane on Home, in the collection's order,
// linking to the collection; an empty one shows no lane but can still be placed
// from Arrange Home, and one that isn't pinned waits under Show more.
test.describe('Home collection lanes', () => {
  test('a collection with items is a lane on Home; an empty one is only in Arrange Home', async ({
    authedPage,
    testUser,
  }) => {
    const first = await seedSavedArticle(testUser, {
      url: 'https://example.com/collected-first',
      title: 'First In The Collection',
      domain: 'example.com',
      content: '<p>One.</p>',
      savedAt: Date.now() - 120_000,
    });
    const second = await seedSavedArticle(testUser, {
      url: 'https://example.com/collected-second',
      title: 'Second In The Collection',
      domain: 'example.com',
      content: '<p>Two.</p>',
      savedAt: Date.now() - 60_000,
    });
    await seedShelfCollection(testUser, {
      id: '3homecoll0001',
      name: 'Thesis sources',
      position: 0,
      pinned: true,
      items: [first, second],
    });
    await seedShelfCollection(testUser, {
      id: '3homecoll0002',
      name: 'Nothing here yet',
      position: 1,
    });
    await seedShelfCollection(testUser, {
      id: '3homecoll0004',
      name: 'Not pinned',
      position: 2,
      items: [first],
    });

    await authedPage.goto('/home');
    const lane = authedPage.getByRole('region', { name: 'Thesis sources' });
    await expect(lane).toBeVisible({ timeout: 15_000 });
    // The collection's own order, not newest-saved first.
    await expect(lane.getByText('First In The Collection')).toBeVisible();
    await expect(lane.getByText('Second In The Collection')).toBeVisible();
    const text = await lane.innerText();
    expect(text.indexOf('First In The Collection')).toBeLessThan(
      text.indexOf('Second In The Collection')
    );
    await expect(lane.getByRole('link', { name: 'See all, Thesis sources' })).toHaveAttribute(
      'href',
      '/shelf?collection=3homecoll0001'
    );

    // The empty collection has no lane, but Arrange Home lists it to place.
    await expect(authedPage.getByRole('region', { name: 'Nothing here yet' })).toHaveCount(0);
    await authedPage.getByRole('button', { name: 'Arrange Home' }).first().click();
    await expect(
      authedPage.getByRole('button', { name: 'Reorder Nothing here yet' })
    ).toBeVisible();

    // Hiding the lane there takes it off Home.
    await authedPage.getByRole('checkbox', { name: /Thesis sources/ }).uncheck();
    await authedPage.keyboard.press('Escape');
    await expect(authedPage.getByRole('region', { name: 'Thesis sources' })).toHaveCount(0);

    // One that isn't pinned has no lane until it's added.
    const loose = authedPage.getByRole('region', { name: 'Not pinned' });
    await expect(loose).toHaveCount(0);
    await authedPage.getByRole('button', { name: /^Show more/ }).click();
    await authedPage.getByRole('button', { name: 'Add Not pinned to Home' }).click();
    await authedPage.getByRole('button', { name: /^Show less/ }).click();
    await expect(loose).toBeVisible();
  });

  test('a lane can be put in another order, and keeps it', async ({ authedPage, testUser }) => {
    const items: string[] = [];
    for (const [title, wordCount] of [
      ['Middling', 2000],
      ['Longest', 9000],
      // More than a lane holds, so the briefest shows only if the whole collection is sorted.
      ...Array.from({ length: 10 }, (_, i) => [`Filler ${i}`, 3000 + i] as const),
      ['Briefest', 300],
    ] as const) {
      items.push(
        await seedSavedArticle(testUser, {
          url: `https://example.com/${encodeURIComponent(title)}`,
          title,
          wordCount,
          content: '<p>Words.</p>',
        })
      );
    }
    await seedShelfCollection(testUser, {
      id: '3homecoll0003',
      name: 'Sorted',
      position: 0,
      pinned: true,
      items,
    });

    await authedPage.goto('/home');
    const lane = authedPage.getByRole('region', { name: 'Sorted' });
    const titles = lane.locator('.lane-card .title');
    await expect(titles).toHaveCount(12, { timeout: 15_000 });

    await expect(titles.first()).toHaveText('Middling');

    await lane.getByRole('button', { name: 'Sort Sorted, collection order' }).click();
    await lane.getByRole('button', { name: 'Shortest first' }).click();
    await expect(titles.first()).toHaveText('Briefest');
    await expect(titles.nth(1)).toHaveText('Middling');

    await authedPage.reload();
    await expect(titles.first()).toHaveText('Briefest', { timeout: 15_000 });
    await expect(lane.getByRole('button', { name: 'Sort Sorted, shortest first' })).toBeVisible();
    // Only that lane.
    await expect(
      authedPage.getByRole('button', { name: 'Sort Recently saved, newest first' })
    ).toBeVisible();
  });
});
