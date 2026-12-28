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

test('the welcome tour stays on top of Home until dismissed, and Show more brings it back', async ({
  authedPage,
  testUser,
}) => {
  await seedSavedArticle(testUser, { url: 'https://example.com/kept', title: 'A Kept Piece' });
  await authedPage.goto('/home');
  const tour = authedPage.getByRole('button', { name: 'New here? Start with a two-minute tour' });
  await expect(tour).toBeVisible({ timeout: 15_000 });
  await expect(authedPage.getByText('A Kept Piece').first()).toBeVisible();

  // Skyreader's suggestions wait under Show more rather than filling Home.
  const more = authedPage.getByRole('region', { name: 'More for Home' });
  await expect(more.getByRole('button', { name: /^Show more/ })).toContainText('Random picks');
  await expect(authedPage.getByRole('region', { name: 'Random picks' })).toHaveCount(0);
  if (SHOTS)
    await authedPage.screenshot({ path: `${SHOTS}/home-welcome-lanes.png`, fullPage: true });

  await authedPage.getByRole('button', { name: 'Dismiss the welcome tour' }).click();
  await expect(tour).toHaveCount(0);
  await authedPage.reload();
  await expect(authedPage.getByText('A Kept Piece').first()).toBeVisible({ timeout: 15_000 });
  await expect(tour).toHaveCount(0);

  await more.getByRole('button', { name: /^Show more/ }).click();
  await expect(tour).toBeVisible();
  await expect(authedPage.getByRole('button', { name: 'Dismiss the welcome tour' })).toHaveCount(0);
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/home-show-more.png`, fullPage: true });
  await more.getByRole('button', { name: 'Add Welcome tour to Home' }).click();
  await expect(authedPage.getByRole('button', { name: 'Dismiss the welcome tour' })).toBeVisible();
});

test('the welcome tour opens in the reader, and its links offer Save', async ({ authedPage }) => {
  await authedPage.goto('/home');
  await authedPage
    .getByRole('button', { name: 'New here? Start with a two-minute tour' })
    .click({ timeout: 15_000 });
  const reader = authedPage.locator('.reader-overlay');
  await expect(reader.locator('.reader-title')).toHaveText('Welcome to Skyreader');
  await expect(reader.locator('.reader-favicon')).toHaveAttribute('src', '/icons/icon-192.svg');
  await expect(reader.getByRole('heading', { name: 'Highlighting and note taking' })).toBeVisible();
  // Lives in the app: a reload reopens it from the URL.
  await expect(authedPage).toHaveURL(/read=skyreader%3Awelcome/);
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/welcome.png` });
  // Scrolled to first and left to settle, as a reader would: the menu closes on
  // a scroll, and Playwright's own scroll-into-view lands its event late.
  const tapLink = async (name: string) => {
    const link = reader.locator('.reader-body').getByRole('link', { name });
    await link.scrollIntoViewIfNeeded();
    await authedPage.waitForTimeout(300);
    await link.click();
  };
  await tapLink('An app can be a home-cooked meal');
  const menu = authedPage.locator('.link-menu');
  await expect(menu.getByRole('menuitem', { name: 'Save to Skyreader' })).toBeVisible();
  await authedPage.keyboard.press('Escape');
  await authedPage.reload();
  await expect(reader.locator('.reader-title')).toHaveText('Welcome to Skyreader', {
    timeout: 15_000,
  });
  await tapLink('Augmenting Long-term Memory');
  await expect(menu.getByRole('menuitem', { name: 'Save to Skyreader' })).toBeVisible();
  await authedPage.keyboard.press('Escape');

  // The practice highlight it asks for doesn't end the first run.
  await reader.locator('.reader-body p').first().dblclick();
  await expect(reader.locator('.reader-body mark').first()).toBeVisible();
  await authedPage.goBack();
  await expect(authedPage.getByRole('heading', { name: 'Save something to read' })).toBeVisible();
  // Feedback is the app's own board: it goes straight there, no menu.
  await authedPage.goto('/home?read=skyreader%3Awelcome');
  await tapLink('Feedback');
  await expect(authedPage).toHaveURL(/\/feedback$/);
  await expect(menu).toHaveCount(0);
});

test.describe('in the old design', () => {
  test.use({ oldDesign: true });

  test("Home keeps a paste box in the masthead once there's something saved", async ({
    authedPage,
    testUser,
  }) => {
    await seedSavedArticle(testUser, {
      url: 'https://essays.example/already-saved',
      title: 'Already Saved',
      domain: 'essays.example',
      content: '<p>' + 'Words worth reading. '.repeat(40) + '</p>',
      wordCount: 120,
    });
    await authedPage.goto('/home');
    const masthead = authedPage.locator('.masthead');
    // The library has loaded (its lanes show the save), so this isn't the first run.
    await expect(authedPage.getByText('Already Saved').first()).toBeVisible({ timeout: 15_000 });
    await expect(masthead.getByRole('heading', { level: 1 })).not.toHaveText(
      'Welcome to Skyreader'
    );
    // One paste box, the masthead's: the first run's is gone.
    await expect(authedPage.getByRole('textbox', { name: 'Article URL' })).toHaveCount(1);
    await expect(masthead.getByRole('textbox', { name: 'Article URL' })).toBeVisible();
    if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/home-masthead-add.png` });
    await masthead.getByRole('button', { name: 'Add a source, import, or upload' }).click();
    await expect(authedPage.getByRole('dialog')).toBeVisible();
  });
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

async function seedThree(testUser: Parameters<typeof seedSavedArticle>[0], host: string) {
  const now = Date.now();
  for (let i = 1; i <= 3; i++) {
    await seedSavedArticle(testUser, {
      url: `https://${host}/post-${i}`,
      title: `${host} post ${i}`,
      domain: host,
      content: '<p>' + 'Words worth reading. '.repeat(40) + '</p>',
      wordCount: 120,
      savedAt: now - i * 60_000,
    });
  }
}

test('Home suggests following a site saved from three times', async ({ authedPage, testUser }) => {
  await seedThree(testUser, 'essays.example');
  await seedThree(testUser, 'nofeed.example');
  await authedPage.route('**/api/v2/feeds/discover?**', (route) => {
    const url = new URL(route.request().url()).searchParams.get('url') ?? '';
    return route.fulfill({
      json: url.includes('essays.example')
        ? { feeds: ['https://essays.example/feed.xml'], standardSite: null }
        : { feeds: [], standardSite: null },
    });
  });
  await authedPage.route('**/api/v2/feeds/fetch?**', (route) =>
    route.fulfill({ json: { items: [], title: 'Essays' } })
  );

  await authedPage.goto('/home');
  const card = authedPage.getByRole('region', {
    name: 'Authors and publications you frequently read',
  });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.getByText('essays.example')).toBeVisible();
  await expect(card.getByText('3 saves')).toBeVisible();
  // Nothing to follow there, so not offered.
  await expect(card.getByText('nofeed.example')).toHaveCount(0);
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/home-suggestions.png` });

  const created = authedPage.waitForResponse(
    (r) => r.url().includes('/api/subscriptions') && r.request().method() === 'POST'
  );
  await card.getByRole('button', { name: 'Follow essays.example' }).click();
  expect((await created).request().postDataJSON()).toMatchObject({
    feedUrl: 'https://essays.example/feed.xml',
  });
  // Followed, so it's no longer a suggestion, and the card has nothing left.
  await expect(card).toHaveCount(0);
});

test('a dismissed site suggestion stays dismissed', async ({ authedPage, testUser }) => {
  await seedThree(testUser, 'essays.example');
  await seedThree(testUser, 'notes.example');
  await authedPage.route('**/api/v2/feeds/discover?**', (route) => {
    const host = new URL(new URL(route.request().url()).searchParams.get('url') ?? '').host;
    return route.fulfill({ json: { feeds: [`https://${host}/feed.xml`], standardSite: null } });
  });
  await authedPage.goto('/home');
  const card = authedPage.getByRole('region', {
    name: 'Authors and publications you frequently read',
  });
  await expect(card.getByText('essays.example')).toBeVisible({ timeout: 15_000 });
  await card.getByRole('button', { name: "Don't suggest essays.example again" }).click();
  await expect(card.getByText('essays.example')).toHaveCount(0);
  await expect(card.getByText('notes.example')).toBeVisible();

  // Back again: the other site shows, so the card has loaded, and the
  // dismissed one doesn't.
  await authedPage.reload();
  await expect(card.getByText('notes.example')).toBeVisible({ timeout: 15_000 });
  await expect(card.getByText('essays.example')).toHaveCount(0);
});

test('Feeds stays quiet until something is followed', async ({ authedPage }) => {
  await authedPage.goto('/feeds');
  await expect(authedPage.getByText("You're not following anything yet")).toBeVisible({
    timeout: 15_000,
  });
  await expect(authedPage.getByRole('button', { name: 'Save something to read' })).toBeVisible();
  await expect(authedPage.getByRole('button', { name: 'Follow a site or RSS feed' })).toBeVisible();
  // The feed-reader tools fold away.
  const opml = authedPage.getByRole('button', { name: 'Import OPML' });
  await expect(opml).toBeHidden();
  await expect(authedPage.getByText('Make my feed list public', { exact: true })).toBeHidden();
  if (SHOTS) await authedPage.screenshot({ path: `${SHOTS}/feeds-empty.png`, fullPage: true });
  await authedPage.getByText('Coming from another feed reader?').click();
  await expect(opml).toBeVisible();
});

test('the first save by paste offers the quicker way to save, once', async ({
  authedPage,
  testUser,
}) => {
  // The extractor and the save API aren't reachable from this stack, so both
  // answer here.
  await authedPage.route('**/api/extract', (route) =>
    route.fulfill({
      json: {
        title: 'A First Save',
        content: '<p>' + 'Words worth reading. '.repeat(40) + '</p>',
        textContent: 'Words worth reading.',
        excerpt: null,
        byline: null,
        siteName: null,
        image: null,
        published: null,
        wordCount: 120,
      },
    })
  );
  await authedPage.route('**/api/saved', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const posted = route.request().postDataJSON();
    return route.fulfill({
      json: {
        rkey: posted.rkey,
        uri: `at://${testUser.did}/app.skyreader.feed.saved/${posted.rkey}`,
        url: posted.url,
        savedAt: new Date().toISOString(),
      },
    });
  });
  await authedPage.goto('/home');
  const field = authedPage.getByRole('textbox', { name: 'Article URL' });
  await field.fill('https://essays.example/first', { timeout: 15_000 });
  await field.press('Enter');
  const tip = authedPage.getByText('Saved. Next time, save straight from the page.');
  await expect(tip).toBeVisible({ timeout: 15_000 });
  await expect(authedPage.getByRole('link', { name: 'Get the Chrome extension' })).toBeVisible();
  expect(
    await authedPage.evaluate(() => localStorage.getItem('skyreader-first-save-tip'))
  ).not.toBeNull();
});
