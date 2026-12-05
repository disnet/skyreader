import { test, expect } from './fixtures';
import { seedSavedArticle } from './seed';

// The end of an article: "Watch for updates" sits on the "Come back to this"
// row, and turning it on survives a reload. (Save-then-watch on a feed post
// isn't covered: the e2e session can't write saves to the backend.)
test.describe('Watch for updates at the end of an article', () => {
  test('sits beside Come back, and toggles the watch', async ({ authedPage, testUser }) => {
    const rkey = await seedSavedArticle(testUser, {
      url: 'https://example.com/keeps-moving',
      title: 'Keeps Moving',
      domain: 'example.com',
      content: '<p>Some pieces keep moving after you read them.</p>',
    });
    const key = `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`;
    await authedPage.goto(`/saved?read=${encodeURIComponent(key)}`);

    const reader = authedPage.locator('.reader-overlay');
    const row = reader.locator('.come-back');
    await expect(row.getByRole('button', { name: /Come back to this/ })).toBeVisible({
      timeout: 15_000,
    });
    const watch = row.getByRole('button', { name: 'Watch for updates' });
    await expect(watch).toBeEnabled({ timeout: 15_000 });

    const set = authedPage.waitForResponse(
      (r) => r.url().includes('/api/saved/watches') && r.request().method() !== 'GET'
    );
    await watch.click();
    await set;
    const stop = row.getByRole('button', { name: /Watching for updates/ });
    await expect(stop).toBeVisible();

    await authedPage.reload();
    await expect(
      authedPage.locator('.reader-overlay .come-back').getByRole('button', {
        name: /Watching for updates/,
      })
    ).toBeEnabled({ timeout: 15_000 });
  });
});
