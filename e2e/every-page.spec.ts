import { test, expect } from './fixtures';
import { cleanupFeedItems, seedFeedItems, seedSavedArticle, seedSubscription } from './seed';

// Every page opens without a script error, in both layouts, and the reader does.
const FEED_URL = 'https://example.com/every-page.xml';
const TITLE = 'A Small Harbour';
test.afterEach(() => cleanupFeedItems(FEED_URL));

for (const { name, width } of [
  { name: 'a computer', width: 1360 },
  { name: 'a phone', width: 390 },
]) {
  test(`every page and the reader work on ${name}`, async ({ authedPage: page, testUser }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    await seedSavedArticle(testUser, {
      url: 'https://every.example/harbour',
      title: TITLE,
      domain: 'every.example',
      contentType: 'article',
      content: '<p>The boats come in at six.</p>',
    });
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: 'Field notes' });
    await seedFeedItems(FEED_URL, [{ guid: 'every-1', title: 'A post to read' }]);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    for (const [path, shows] of [
      ['/home', TITLE],
      ['/feeds', 'A post to read'],
      ['/saved', TITLE],
      ['/shelf', TITLE],
      ['/highlights', 'highlight'],
      ['/linkblog', 'Nothing posted yet'],
      ['/discover', 'Publications'],
      ['/sources', 'Field notes'],
      ['/settings/reading', 'Show unread counts'],
    ]) {
      await page.goto(path);
      await expect(page.locator('main').getByText(shows).first()).toBeVisible({ timeout: 15_000 });
    }

    await page.goto('/saved');
    await page.locator('article.bookmark-card').getByText(TITLE).click();
    await expect(page.locator('.reader-overlay').getByText('The boats come in')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.reader-overlay')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
