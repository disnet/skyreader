import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { liftPage } from './phone-reader';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedSavedArticle,
  seedShelfCollection,
  seedSubscription,
  type TestUser,
} from './seed';
import { PHONE, expectNoZoomingFields } from './ios-zoom';

// iOS Safari zooms into any text field under 16px on focus (see ios-zoom.ts).
// Every field a reader can type into on a phone belongs in here: a page whose
// fields show on load goes in PAGES; one behind a tap gets its own test.
test.use(PHONE);

// /home and /saved: a new account's paste-a-link box.
const PAGES = [
  '/settings/linkblog',
  '/settings/other-apps',
  '/settings/ai-apps',
  '/sources',
  '/discover',
  '/shelf?collection=read-along',
  '/home',
  '/saved',
];

for (const path of PAGES) {
  test(`text fields on ${path} are at least 16px`, async ({ authedPage: page }) => {
    await page.goto(path);
    await expect(page.locator('input, textarea, select').first()).toBeVisible({ timeout: 15_000 });
    await expectNoZoomingFields(page, path);
  });
}

// An empty Feeds folds its fields (discovery search, sync) under one line.
test('the folded feed-reader tools on an empty /feeds are at least 16px', async ({
  authedPage: page,
}) => {
  await page.goto('/feeds');
  await page.getByText('Coming from another feed reader?').click({ timeout: 15_000 });
  await expect(page.locator('input, textarea, select').first()).toBeVisible({ timeout: 15_000 });
  await expectNoZoomingFields(page, '/feeds');
});

test("a folder's rename field on /sources is at least 16px", async ({
  authedPage: page,
  testUser,
}) => {
  await seedSubscription(testUser, {
    feedUrl: 'https://example.com/ios-zoom/feed.xml',
    title: 'Filed Feed',
    category: 'Reading',
  });
  await page.goto('/sources');
  await page
    .getByRole('button', { name: 'Rename folder Reading' })
    .first()
    .click({ timeout: 15_000 });
  await expect(page.getByRole('textbox', { name: 'Folder name' })).toBeVisible();
  await expectNoZoomingFields(page, '/sources rename');
});

test('the fields for where a collection is kept are at least 16px', async ({
  authedPage: page,
  testUser,
}) => {
  await seedShelfCollection(testUser, { id: '3ioszoomkept', name: 'Kept Zoom', position: 0 });
  await page.route('**/api/integrations/status', (route) =>
    route.fulfill({ json: { scopeStatus: { semble: false, margin: false, bookmarks: true } } })
  );
  await page.route('**/api/shelf/bookmark-tags', (route) =>
    route.fulfill({
      json: {
        tags: Array.from({ length: 12 }, (_, i) => ({ tag: `tag-${i}`, count: 1 })),
        truncated: false,
      },
    })
  );
  await page.goto('/shelf?collection=3ioszoomkept&share=pick');
  await expect(page.getByRole('textbox', { name: 'New tag name' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('searchbox', { name: 'Search yours' })).toBeVisible();
  await expectNoZoomingFields(page, 'Who can see it');
});

test('the Come back to this day field is at least 16px', async ({ authedPage: page, testUser }) => {
  await seedSavedArticle(testUser, {
    url: 'https://example.com/ios-zoom/come-back',
    title: 'Come Back Zoom',
    domain: 'example.com',
    content: '<p>Text.</p>',
  });
  await page.goto('/saved');
  const card = page.locator('.bookmark-card', { hasText: 'Come Back Zoom' });
  await card.locator('.menu-trigger').click({ timeout: 15_000 });
  await page.getByRole('menuitem', { name: 'Come back to this' }).click();
  await expect(page.getByLabel('On a day')).toBeVisible();
  await expectNoZoomingFields(page, 'Come back to this');
});

async function setArticleFontSize(page: Page, px: number) {
  await page.evaluate((size) => {
    const key = 'skyreader-preferences';
    const prefs = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...prefs, articleFontSize: size }));
  }, px);
}

async function openArticle(page: Page, user: TestUser) {
  await seedSavedArticle(user, {
    url: 'https://example.com/ios-zoom/article',
    title: 'A Small Print Article',
    domain: 'example.com',
    contentType: 'article',
    content: Array.from(
      { length: 8 },
      (_, i) =>
        `<p>Paragraph ${i} carries enough words that a tap in the middle of it lands on prose.</p>`
    ).join(''),
    wordCount: 120,
  });

  await page.goto('/?saved=true');
  await page.getByText('A Small Print Article').first().click({ timeout: 15_000 });
  await expect(page.locator('.reader-body p').first()).toBeVisible({ timeout: 15_000 });
}

// The note editor sizes its handwriting off the article (x0.9), so it clears
// 16px at the default 18px and zooms at anything under ~17.8px. Test the floor.
test('the margin note editor is at least 16px at the smallest article size', async ({
  authedPage: page,
  testUser,
}) => {
  await setArticleFontSize(page, 14);
  await openArticle(page, testUser);

  // Double-tap marks the paragraph; tapping the mark offers its note.
  const paragraph = (await page.locator('.reader-body p').nth(2).boundingBox())!;
  const x = paragraph.x + paragraph.width / 2;
  const y = paragraph.y + Math.min(paragraph.height / 2, 10);
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
  const mark = page.locator('.reader-body mark.highlight').first();
  await expect(mark).toBeVisible();

  await page.waitForTimeout(400);
  await mark.tap();
  await page.getByRole('button', { name: 'Add a note' }).tap();

  await expect(page.locator('.marginalia-note textarea')).toBeVisible();
  await expectNoZoomingFields(page, 'the margin note editor');
});

test('the channel editor is at least 16px, rules included', async ({ authedPage: page }) => {
  await page.goto('/feeds');
  await page.locator('h1').getByRole('button', { name: 'Feeds' }).tap({ timeout: 15_000 });
  await page.locator('.feed-switcher').getByRole('button', { name: 'New channel' }).first().tap();
  await expect(page.locator('#channel-name')).toBeVisible();
  await page.getByRole('button', { name: /Sources that match/ }).tap();
  await page.getByRole('radio', { name: /Recently Added/ }).check();
  await expect(page.locator('#recent-days')).toBeVisible();
  await expectNoZoomingFields(page, 'the channel editor');
});

test("a save's details editor is at least 16px", async ({ authedPage: page, testUser }) => {
  await openArticle(page, testUser);
  await liftPage(page);
  await page.getByRole('button', { name: /Actions for this piece/ }).tap();
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await page.getByRole('button', { name: 'Edit details' }).tap();
  await expect(page.getByRole('dialog').locator('textarea')).toBeVisible();
  await expectNoZoomingFields(page, 'the details editor');
});

test("the reader's tag and collection fields are at least 16px", async ({
  authedPage: page,
  testUser,
}) => {
  await openArticle(page, testUser);
  await liftPage(page);
  await page.getByRole('button', { name: /Actions for this piece/ }).tap();
  await page.getByRole('button', { name: 'Add to a collection', exact: true }).tap();
  await expect(page.getByLabel('Find or create a collection')).toBeVisible();
  await expectNoZoomingFields(page, "the reader's collections");
  await page.getByRole('button', { name: 'Back to all actions' }).tap();
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await page.getByRole('button', { name: 'Tags' }).tap();
  await expect(page.getByLabel('Find or create a tag')).toBeVisible();
  await expectNoZoomingFields(page, "the reader's tags");
});

test("the Shelf's new collection field is at least 16px", async ({
  authedPage: page,
  testUser,
}) => {
  await seedShelfCollection(testUser, { id: '3shelfzoom0001', name: 'Reading list', position: 0 });
  await page.goto('/shelf');
  await page.getByRole('button', { name: 'New collection' }).click({ timeout: 15_000 });
  await expect(page.getByPlaceholder('Collection name')).toBeVisible();
  await expectNoZoomingFields(page, 'the Shelf');
});

test('the search field beside the bar is at least 16px', async ({ authedPage: page }) => {
  await page.goto('/shelf');
  await page.getByRole('button', { name: 'Search', exact: true }).tap({ timeout: 15_000 });
  await expect(page.getByTestId('search-input')).toBeVisible();
  await expectNoZoomingFields(page, 'search');
});

test('the Desk’s find field is at least 16px', async ({ authedPage: page, testUser }) => {
  // So that Home isn’t the first run’s, which has no Desk.
  await seedSavedArticle(testUser, { url: 'https://example.com/ios-zoom/desk', title: 'A Save' });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Find something to read' }).tap({ timeout: 15_000 });
  await expect(page.getByRole('searchbox', { name: /^Search your saves/ })).toBeVisible();
  await expectNoZoomingFields(page, 'the Desk’s find field');
});

test('the Add dialog’s field is at least 16px', async ({ authedPage: page }) => {
  await page.goto('/home');
  await page.getByRole('button', { name: 'Add', exact: true }).first().tap({ timeout: 15_000 });
  await expect(page.getByRole('textbox', { name: 'A link, a website or an @name' })).toBeVisible();
  await expectNoZoomingFields(page, 'the Add dialog');
});

test("the filter in an article's link list is at least 16px", async ({
  authedPage: page,
  testUser,
}) => {
  // More than eight links brings the filter field.
  await seedSavedArticle(testUser, {
    url: 'https://example.com/ios-zoom/links',
    title: 'An Article Full Of Links',
    domain: 'example.com',
    contentType: 'article',
    content: `<p>${Array.from(
      { length: 9 },
      (_, i) => `<a href="https://elsewhere.example/page-${i}">another page number ${i}</a>`
    ).join(' ')}</p>`,
    wordCount: 60,
  });
  await page.goto('/?saved=true');
  await page.getByText('An Article Full Of Links').first().click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Show all 9 links' }).tap({ timeout: 15_000 });
  await expect(page.getByRole('searchbox', { name: 'Filter links' })).toBeVisible();
  await expectNoZoomingFields(page, "the article's link filter");
});

test('the words field for hiding a site’s posts is at least 16px', async ({
  authedPage: page,
  testUser,
}) => {
  const feedUrl = 'https://example.com/ios-zoom/site.xml';
  await seedSubscription(testUser, { feedUrl, title: 'A Site' });
  await seedFeedItems(feedUrl, [{ guid: 'ios-zoom-post', title: 'A post' }]);
  await page.goto('/feeds');
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('button', { name: 'Sites', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More for A Site' }).click();
  await page.getByRole('menuitem', { name: 'Hide some posts…' }).click();
  await expect(page.getByLabel('Words in the title')).toBeVisible();
  await expectNoZoomingFields(page, 'hide some posts');
  await cleanupFeedItems(feedUrl);
});
