import { test, expect } from './fixtures';
import { seedSavedArticle } from './seed';

// Read-it-later first, following later. A new account's Home leads with a
// paste-a-link box, with bringing feeds from another reader folded away; a
// saved article offers to follow the site it came from, an Atmosphere
// publication ahead of the site's web feed.

const SHOTS = process.env.ONBOARDING_SHOTS;

test("a new account's Home leads with saving, and folds the feed options away", async ({
  authedPage,
}) => {
  await authedPage.goto('/home');
  await expect(authedPage.getByRole('heading', { name: 'Welcome to Skyreader' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(authedPage.getByRole('heading', { name: 'Save something to read' })).toBeVisible();
  await expect(authedPage.getByRole('textbox', { name: 'Article URL' })).toBeVisible();
  // The Article URL field isn't focused on load: Home isn't a dialog.
  await expect(authedPage.getByRole('textbox', { name: 'Article URL' })).not.toBeFocused();

  const followSite = authedPage.getByRole('button', { name: 'Follow a site or RSS feed' });
  await expect(followSite).toBeHidden();
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/home-first-run.png`, fullPage: true });
  await authedPage.getByText('Coming from another feed reader?').click();
  await expect(followSite).toBeVisible();
  await expect(authedPage.getByRole('button', { name: 'Import OPML' })).toBeVisible();
});

test('the empty Queue has a paste box', async ({ authedPage }) => {
  await authedPage.goto('/saved');
  await expect(authedPage.getByText('Your Queue is empty')).toBeVisible({ timeout: 15_000 });
  await expect(authedPage.getByRole('textbox', { name: 'Article URL' })).toBeVisible();
});

async function openSave(page: import('@playwright/test').Page, title: string) {
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: title }).click({ timeout: 15_000 });
  const reader = page.locator('.reader-overlay');
  await expect(reader.locator('.reader-title')).toHaveText(title, { timeout: 15_000 });
  return reader;
}

test('a saved article offers to follow its site, and then says Following', async ({
  authedPage,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://essays.example/how-cities-remember',
    title: 'How Cities Remember',
    domain: 'essays.example',
    content: '<p>' + 'Words worth reading. '.repeat(60) + '</p>',
    wordCount: 180,
  });
  let discovers = 0;
  await authedPage.route('**/api/v2/feeds/discover?**', (route) => {
    discovers++;
    return route.fulfill({
      json: {
        feeds: [
          'https://essays.example/how-cities-remember/comments/feed/',
          'https://essays.example/feed.xml',
        ],
        standardSite: null,
      },
    });
  });
  // The subscription itself is the backend's; what the first fetch finds
  // doesn't matter here.
  await authedPage.route('**/api/v2/feeds/fetch?**', (route) =>
    route.fulfill({ json: { items: [], title: 'Essays' } })
  );

  const reader = await openSave(authedPage, 'How Cities Remember');
  const follow = reader.getByRole('button', { name: 'Follow essays.example' });
  await expect(follow).toBeVisible();
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/reader-follow.png` });

  const created = authedPage.waitForResponse(
    (r) => r.url().includes('/api/subscriptions') && r.request().method() === 'POST'
  );
  await follow.click();
  const response = await created;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({
    feedUrl: 'https://essays.example/feed.xml',
  });
  await expect(reader.getByRole('link', { name: 'Following' })).toBeVisible();
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/reader-following.png` });
  expect(discovers).toBe(1);
});

test('a saved article on an Atmosphere publication follows the publication', async ({
  authedPage,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://ada.example/notes-on-attention',
    title: 'Notes on Attention',
    domain: 'ada.example',
    content: '<p>' + 'Words worth reading. '.repeat(60) + '</p>',
    wordCount: 180,
  });
  await authedPage.route('**/api/v2/feeds/discover?**', (route) =>
    route.fulfill({
      json: {
        feeds: ['https://ada.example/rss'],
        standardSite: {
          did: 'did:plc:adaexample',
          publicationUri: 'at://did:plc:adaexample/site.standard.publication/3kada',
          name: 'Ada Writes',
          url: 'https://ada.example',
        },
      },
    })
  );

  const reader = await openSave(authedPage, 'Notes on Attention');
  await expect(reader.getByRole('button', { name: 'Follow Ada Writes' })).toBeVisible();
});

test('a saved article with no feed offers nothing', async ({ authedPage, testUser }) => {
  await seedSavedArticle(testUser, {
    url: 'https://nofeed.example/a-page',
    title: 'A Page With No Feed',
    domain: 'nofeed.example',
    content: '<p>' + 'Words worth reading. '.repeat(60) + '</p>',
    wordCount: 180,
  });
  const answered = authedPage.waitForResponse('**/api/v2/feeds/discover?**');
  await authedPage.route('**/api/v2/feeds/discover?**', (route) =>
    route.fulfill({ json: { feeds: [], standardSite: null } })
  );
  const reader = await openSave(authedPage, 'A Page With No Feed');
  await answered;
  await expect(reader.locator('.follow-source')).toHaveCount(0);
});
