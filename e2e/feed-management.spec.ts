import { test, expect } from './fixtures';
import { seedSubscription } from './seed';

// Where channels and sources are listed.
test.beforeEach(({ authedPage }) => authedPage.goto('/feeds'));

test.describe('Feed Management', () => {
  test('add feed by URL via the add button', async ({ authedPage }) => {
    // The "+" opens the Add modal on its Website tab
    await authedPage.locator('button.add-trigger[aria-label="Add"]:visible').first().click();

    await authedPage.getByRole('tab', { name: 'Website' }).click();
    const addFeedInput = authedPage.getByRole('textbox', { name: 'Website or feed URL' });
    await expect(addFeedInput).toBeVisible({ timeout: 15_000 });
    await addFeedInput.fill('https://xkcd.com/atom.xml');
    await expect(addFeedInput).toHaveValue('https://xkcd.com/atom.xml');

    await authedPage.locator('.modal-content button.add-btn', { hasText: 'Add' }).click();

    // Navigate to the sources page via SPA navigation (preserves store state)
    await authedPage.getByRole('button', { name: 'Account and more' }).click();
    await authedPage.getByRole('link', { name: 'Manage Sources' }).click();
    await expect(authedPage.locator('.source-title', { hasText: 'xkcd' })).toBeVisible({
      timeout: 30_000,
    });
  });

  test('sources page exports the list and removes a feed', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, {
      feedUrl: 'https://example.com/delete-test.xml',
      title: 'Delete Test Feed',
    });

    await authedPage.reload();
    await authedPage.goto('/sources');

    const sourceRow = authedPage.locator('.source-row', {
      has: authedPage.locator('.source-title', { hasText: 'Delete Test Feed' }),
    });
    await expect(sourceRow).toBeVisible({ timeout: 15_000 });

    // The feed list leaves from here, where people look for it.
    const download = authedPage.waitForEvent('download');
    await authedPage.getByRole('button', { name: 'Export OPML' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.opml$/);

    // Accept the confirm dialog that pops up on Remove
    authedPage.on('dialog', (dialog) => dialog.accept());

    // Click the row's inline Remove action button
    await sourceRow.locator('button.action-btn.danger[aria-label="Remove"]').click();

    // Row should disappear
    await expect(sourceRow).not.toBeVisible({ timeout: 10_000 });
  });

  test('articles load after adding feed', async ({ authedPage }) => {
    await authedPage.locator('button.add-trigger[aria-label="Add"]:visible').first().click();

    await authedPage.getByRole('tab', { name: 'Website' }).click();
    const addFeedInput = authedPage.getByRole('textbox', { name: 'Website or feed URL' });
    await expect(addFeedInput).toBeVisible({ timeout: 15_000 });
    await addFeedInput.fill('https://xkcd.com/atom.xml');
    await expect(addFeedInput).toHaveValue('https://xkcd.com/atom.xml');

    await authedPage.locator('.modal-content button.add-btn', { hasText: 'Add' }).click();

    // Already on the main feed — articles should load as the feed is fetched
    await expect(authedPage.locator('article.article-item').first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test('multiple feeds show on sources page', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, {
      feedUrl: 'https://example.com/feed1.xml',
      title: 'Multi Feed One',
    });
    await seedSubscription(testUser, {
      feedUrl: 'https://example.com/feed2.xml',
      title: 'Multi Feed Two',
    });
    await seedSubscription(testUser, {
      feedUrl: 'https://example.com/feed3.xml',
      title: 'Multi Feed Three',
    });

    await authedPage.reload();
    await authedPage.goto('/sources');

    await expect(authedPage.locator('.source-title', { hasText: 'Multi Feed One' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(authedPage.locator('.source-title', { hasText: 'Multi Feed Two' })).toBeVisible();
    await expect(
      authedPage.locator('.source-title', { hasText: 'Multi Feed Three' })
    ).toBeVisible();
  });
});

test.describe('Feed Management on a phone', () => {
  test.use({ viewport: { width: 393, height: 727 }, hasTouch: true, isMobile: true });

  test('remove feed confirms inside the row menu', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, {
      feedUrl: 'https://example.com/phone-delete-test.xml',
      title: 'Phone Delete Feed',
    });

    await authedPage.goto('/sources');
    const sourceRow = authedPage.locator('.source-row', {
      has: authedPage.locator('.source-title', { hasText: 'Phone Delete Feed' }),
    });
    await expect(sourceRow).toBeVisible({ timeout: 15_000 });

    // The menu asks itself; a native confirm() from it didn't hold on phones.
    const dialogs: string[] = [];
    authedPage.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });

    await sourceRow.getByRole('button', { name: /More actions/ }).tap();
    await authedPage.getByRole('menuitem', { name: 'Remove', exact: true }).tap();

    // First tap arms Remove and keeps the menu open.
    const armed = authedPage.getByRole('menuitem', { name: 'Remove?' });
    await expect(armed).toBeVisible();
    await expect(sourceRow).toBeVisible();

    // A second tap right after the first is a double-tap and doesn't count.
    await authedPage.waitForTimeout(500);
    await armed.tap();
    await expect(authedPage.getByRole('menu')).toHaveCount(0);
    await expect(sourceRow).not.toBeVisible({ timeout: 10_000 });
    expect(dialogs).toEqual([]);
  });
});
