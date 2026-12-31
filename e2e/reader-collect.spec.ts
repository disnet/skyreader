import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedSavedArticle,
  seedShelfCollection,
  seedSubscription,
  type TestUser,
} from './seed';

/**
 * Putting the open article in a collection: the line under its title says what it's in,
 * follows into the short row, and opens a picker that `l` opens too. (That an unsaved
 * piece is saved by the first tick is in QuickCollect.component.test.ts.)
 */

const TITLE = 'A Piece To File';
const reader = (page: Page) => page.locator('.reader-overlay');
const row = (page: Page) => reader(page).locator('.reader-header');
const header = (page: Page) => reader(page).locator('.reader-article-header');
const picker = (page: Page) => page.getByRole('dialog', { name: 'Collections' });
const field = (page: Page) => page.getByRole('combobox', { name: 'Find or make a collection' });
const filed = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/items') && r.request().method() === 'POST');

async function open(page: Page, user: TestUser) {
  await seedShelfCollection(user, { id: '3readercoll001', name: 'Field notes', position: 0 });
  await seedShelfCollection(user, { id: '3readercoll002', name: 'Course', position: 1 });
  await seedSavedArticle(user, {
    url: 'https://example.com/file-me',
    title: TITLE,
    domain: 'example.com',
    contentType: 'article',
    content: Array.from({ length: 40 }, (_, i) => `<p>Paragraph ${i} of the piece.</p>`).join(''),
    wordCount: 700,
  });
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: TITLE }).click({ timeout: 15_000 });
  await expect(reader(page).getByText('Paragraph 39 of')).toBeAttached({ timeout: 15_000 });
}

test.describe('in the new design', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the line under the title files it, and says where', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await header(page).getByRole('button', { name: 'Add to a collection' }).click();
    await expect(field(page)).toBeFocused();
    const done = filed(page);
    await picker(page)
      .getByRole('option', { name: /Course/ })
      .click();
    expect((await done).status()).toBe(200);
    await expect(picker(page)).toBeVisible();
    await expect(header(page).getByRole('button', { name: 'In Course' })).toBeVisible();

    // Escape puts away the picker, not the reader, wherever was pressed in it.
    await picker(page).locator('.find svg').click();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await expect(header(page).getByRole('button', { name: 'In Course' })).toBeFocused();
    await expect(reader(page)).toBeVisible();

    // Kept, and said in the row once the title has gone.
    await page.reload();
    await expect(header(page).getByRole('button', { name: 'In Course' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(row(page).getByRole('button', { name: 'In Course' })).toHaveCount(0);
    await reader(page)
      .getByText('Paragraph 30 of')
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await row(page).getByRole('button', { name: 'In Course' }).click();
    await expect(picker(page).getByRole('option', { name: /Course/ })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(picker(page)).toBeInViewport({ ratio: 1 });
  });

  test('a piece unsaved in the reader is saved again and filed', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const { uri } = await page.evaluate(() => ({
      uri: new URL(location.href).searchParams.get('read'),
    }));
    // As after a reload of a feed's article that's saved: the reader's item is the save.
    await page.route('**/api/saved', (route) =>
      route.request().method() === 'POST' ? undefined : route.continue()
    );
    await page.goto(`/feeds?read=${encodeURIComponent(uri!)}`);
    await expect(header(page).getByRole('button', { name: 'Add to a collection' })).toBeVisible({
      timeout: 15_000,
    });
    await page.keyboard.press('s');
    await page.keyboard.press('l');
    const done = filed(page);
    await picker(page)
      .getByRole('option', { name: /Course/ })
      .click();
    await done;
    await expect(header(page).getByRole('button', { name: 'In Course' })).toBeVisible();
  });

  test('an unsaved post come back to from the Desk can still be filed', async ({
    authedPage: page,
    testUser,
  }) => {
    const feed = `https://collect-${Date.now()}.example/feed.xml`;
    await seedShelfCollection(testUser, { id: '3readercoll001', name: 'Field notes', position: 0 });
    await seedSubscription(testUser, { feedUrl: feed, title: 'Collect Feed' });
    await seedFeedItems(feed, [
      { guid: `${feed}#1`, title: 'Only Read', content: '<p>A post nobody saved.</p>' },
    ]);
    const add = header(page).getByRole('button', { name: 'Add to a collection' });
    try {
      await page.goto('/feeds');
      await page.getByRole('button', { name: 'Reader', exact: true }).click({ timeout: 20_000 });
      await expect(add).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Escape');
      await expect(reader(page)).toHaveCount(0);

      await page.getByRole('navigation', { name: 'Places' }).getByText('Home').click();
      await page
        .getByRole('button', { name: /Only Read/ })
        .first()
        .click();
      await expect(add).toBeVisible({ timeout: 15_000 });
      await expect(row(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
      await add.click();
      const done = filed(page);
      await picker(page)
        .getByRole('option', { name: /Field notes/ })
        .click();
      expect((await done).status()).toBe(200);
      await expect(header(page).getByRole('button', { name: 'In Field notes' })).toBeVisible();
    } finally {
      await cleanupFeedItems(feed);
    }
  });

  test('Save is offered in the Queue only for what is not saved, and can be taken back', async ({
    authedPage: page,
    testUser,
  }) => {
    const feed = `https://collect-${Date.now()}.example/feed.xml`;
    const link = 'https://example.com/by-link';
    await seedSubscription(testUser, { feedUrl: feed, title: 'Collect Feed' });
    await seedFeedItems(feed, [
      { guid: `${feed}#1`, title: 'Not Saved', content: '<p>A post nobody saved.</p>' },
      { guid: `${feed}#2`, title: 'Saved By Link', url: link, content: '<p>Its text.</p>' },
    ]);
    await seedSavedArticle(testUser, {
      url: link,
      title: 'Saved By Link',
      content: '<p>Its text.</p>',
    });
    await seedSavedArticle(testUser, {
      url: '',
      title: 'An Upload',
      source: 'upload',
      content: '<p>From a file.</p>',
    });
    const save = row(page).getByRole('button', { name: /^Saved?$/ });
    const finish = row(page).getByRole('button', { name: 'Done', exact: true });
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/saved$/.test(r.url())) posts.push(r.url());
    });
    const says = (title: string) =>
      expect(reader(page).locator('.reader-title')).toHaveText(title, { timeout: 15_000 });
    try {
      await page.goto('/feeds');
      await expect(page.getByText('Not Saved').first()).toBeVisible({ timeout: 20_000 });

      await page.goto('/saved');
      await page.locator('.bookmark-title', { hasText: 'An Upload' }).click({ timeout: 15_000 });
      await says('An Upload');
      await expect(finish).toBeVisible();
      await expect(save).toHaveCount(0);
      await page.keyboard.press('s');

      await page.goto(`/saved?read=${encodeURIComponent(`${feed}#2`)}`);
      await says('Saved By Link');
      await page.keyboard.press('s');

      await page.goto(`/saved?read=${encodeURIComponent(`${feed}#1`)}`);
      await says('Not Saved');
      expect(posts).toEqual([]);
      await expect(save).toHaveText(/Save$/);
      await page.keyboard.press('s');
      await expect(finish).toBeVisible();
      await expect.poll(() => posts.length).toBe(1);
      await page.keyboard.press('s');
      await expect(save).toHaveText(/Save$/);
    } finally {
      await cleanupFeedItems(feed);
    }
  });

  test('l, a name and Enter make a collection with it in', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await page.keyboard.press('l');
    await expect(field(page)).toBeFocused();
    // Letters the reader has keys for are only typed.
    await page.keyboard.type('Tech');
    const done = filed(page);
    await page.keyboard.press('Enter');
    expect((await done).status()).toBe(200);
    await expect(picker(page)).toHaveCount(0);
    await expect(header(page).getByRole('button', { name: 'In Tech' })).toBeFocused();

    // Further down, where the row has slipped away, it comes back with the picker under it.
    await reader(page)
      .getByText('Paragraph 30 of')
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(row(page)).toHaveClass(/hidden/);
    await page.keyboard.press('l');
    const says = row(page).getByRole('button', { name: 'In Tech' });
    await expect(says).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const from = (await says.boundingBox())!;
        return Math.round((await picker(page).boundingBox())!.y - from.y - from.height);
      })
      .toBe(6);
    await page.keyboard.type('fie');
    await page.keyboard.press('Enter');
    await expect(row(page).getByRole('button', { name: 'In Field notes, Tech' })).toBeVisible();
  });
});

test.describe('in the old design', () => {
  test.use({ oldDesign: true, viewport: { width: 1440, height: 900 } });

  test('l opens the same picker, and the page says nothing new', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await expect(header(page).getByRole('button', { name: /collection/ })).toHaveCount(0);
    await page.keyboard.press('l');
    const done = filed(page);
    await page.keyboard.press('Enter');
    expect((await done).status()).toBe(200);
    await expect(reader(page)).toBeVisible();
  });
});
