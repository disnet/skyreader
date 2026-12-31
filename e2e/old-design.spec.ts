import { test, expect } from './fixtures';
import { cleanupFeedItems, seedFeedItems, seedSavedArticle, seedSubscription } from './seed';

/**
 * What readers get until they turn on "Use the new design": the other specs have
 * the new one, so this visits every page without it.
 */
test.use({ oldDesign: true });

const FEED_URL = 'https://example.com/old-design.xml';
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
      url: 'https://old.example/harbour',
      title: TITLE,
      domain: 'old.example',
      contentType: 'article',
      content: '<p>The boats come in at six.</p>',
    });
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: 'Field notes' });
    await seedFeedItems(FEED_URL, [{ guid: 'old-1', title: 'A post to read' }]);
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
      ['/settings/reading', 'Use the new design'],
    ]) {
      await page.goto(path);
      await expect(page.locator('main').getByText(shows).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('navigation', { name: 'Places' })).toHaveCount(0);
    }

    await page.goto('/saved');
    await page.locator('article.bookmark-card').getByText(TITLE).click();
    await expect(page.locator('.reader-overlay').getByText('The boats come in')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.reader-overlay')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('the new design turns on in Settings, and stays on', async ({ authedPage: page }) => {
  await page.goto('/settings/reading');
  await expect(page.locator('.sidebar')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Use the new design' }).click();
  const places = page.getByRole('navigation', { name: 'Places' });
  await expect(places).toBeVisible();
  await page.reload();
  await expect(places).toBeVisible();
  await expect(page.locator('.sidebar')).toBeHidden();
});
