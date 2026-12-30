import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  disableSearch,
  enableSearchFor,
  seedItemLabel,
  seedSavedArticle,
  seedShelfCollection,
  type TestUser,
} from './seed';

/**
 * Search beside the bar on a phone and in it on a computer, what it offers before
 * anything is typed, and Highlights as the Shelf's other side. No plan here has full
 * search unless a test says so: what's searched is on the device.
 */

const phone = { width: 390, height: 844 };
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const sides = (page: Page) => page.getByRole('navigation', { name: 'On your Shelf' });
const overlay = (page: Page) => page.getByTestId('search-overlay');
const field = (page: Page) => page.getByTestId('search-input');
const openSearch = (page: Page) =>
  page.getByRole('button', { name: 'Search', exact: true }).click();

async function seedMarked(user: TestUser) {
  const rkey = await seedSavedArticle(user, {
    url: 'https://look.example/tides',
    title: 'How Tides Work',
    domain: 'look.example',
    contentType: 'article',
    content: '<p>The moon pulls, and a phosphorescent sea follows.</p>',
  });
  await seedSavedArticle(user, {
    url: 'https://look.example/bread',
    title: 'Slow Bread',
    domain: 'look.example',
    contentType: 'article',
    content: '<p>Flour, water, and most of a day.</p>',
  });
  await seedItemLabel(user, {
    itemKey: `at://${user.did}/app.skyreader.feed.saved/${rkey}`,
    itemType: 'saved',
    label: 'highlights',
    props: JSON.stringify({
      highlights: [
        {
          id: 'hl-tides',
          selector: { type: 'TextQuoteSelector', exact: 'The moon pulls' },
          note: 'Ask about estuaries',
          createdAt: Date.now(),
        },
      ],
    }),
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: phone });

  test('search takes the bar’s place, and gives it back', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedMarked(testUser);
    await page.goto('/saved');
    await expect(page.getByText('How Tides Work')).toBeVisible();
    const button = page.getByRole('button', { name: 'Search', exact: true });
    const at = (await button.boundingBox())!;
    const bar = (await places(page).boundingBox())!;
    expect(at.x).toBeGreaterThan(bar.x + bar.width);
    expect(at.y).toBeCloseTo(bar.y, 0);

    await button.click();
    await expect(field(page)).toBeFocused();
    // The field is at the foot, where the bar was.
    await expect
      .poll(async () => (await field(page).boundingBox())!.y)
      .toBeGreaterThanOrEqual(at.y);
    await overlay(page).getByRole('button', { name: 'Back to Queue' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(places(page)).toBeVisible();
    await expect(page).toHaveURL(/\/saved$/);
  });

  test('before typing it says what else there is, and Back returns from there', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedMarked(testUser);
    await page.goto('/saved');
    await expect(page.getByText('How Tides Work')).toBeVisible();
    await openSearch(page);
    const around = page.getByRole('region', { name: 'Look around' });
    for (const name of ['Look back', 'Linkblog', 'Discover']) {
      await expect(around.getByRole('link', { name })).toBeVisible();
    }
    await expect(around).toContainText('1 passage from 1 piece');
    await around.getByRole('link', { name: 'Highlights' }).click();
    await expect(page).toHaveURL(/\/highlights$/);
    await expect(overlay(page)).toHaveCount(0);
    await expect(places(page).getByRole('link', { name: 'Shelf' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await page.goBack();
    await expect(page).toHaveURL(/\/saved$/);
    await expect(overlay(page)).toHaveCount(0);
  });

  test('without full search it looks through the saves and highlights here', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedMarked(testUser);
    await page.goto('/home');
    await expect(places(page)).toBeVisible();
    await openSearch(page);
    const hits = page.locator('.hit-open');

    // By a word in the text alone, shown where it is.
    await field(page).fill('phosphorescent');
    await expect(hits).toHaveCount(1);
    await expect(hits).toContainText('How Tides Work');
    await expect(hits.locator('mark')).toHaveText('phosphorescent');
    // By a note.
    await field(page).fill('estuaries');
    await expect(hits.locator('mark')).toHaveText('estuaries');
    await page.getByRole('radio', { name: 'Saved' }).click();
    await expect(page.getByRole('radio', { name: 'Read' })).toHaveCount(0);
    await field(page).fill('bread');
    await expect(hits).toContainText(['Slow Bread']);
    await page.getByRole('radio', { name: 'Highlighted' }).click();
    await expect(page.getByText('Nothing matches “bread” in highlighted.')).toBeVisible();
    await page.getByRole('radio', { name: 'Everything' }).click();

    await hits.click();
    await expect(page.locator('.reader-title')).toHaveText('Slow Bread');
    await page.goBack();
    await expect(hits).toBeVisible();

    // What was opened from is offered again.
    await page.getByRole('button', { name: 'Clear search' }).click();
    const recent = page.getByRole('region', { name: 'Recent', exact: true });
    await recent.getByRole('button', { name: 'bread' }).click();
    await expect(hits).toContainText(['Slow Bread']);
    await page.getByRole('button', { name: 'Clear search' }).click();
    await recent.getByRole('button', { name: 'Clear recent searches' }).click();
    await expect(recent).toHaveCount(0);
  });

  test('the Shelf has two sides, and opens on the one it was left on', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedMarked(testUser);
    await page.goto('/shelf');
    const shelf = places(page).getByRole('link', { name: 'Shelf' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shelf');
    const before = await sides(page).boundingBox();
    await sides(page).getByRole('link', { name: 'Highlights' }).click();
    await expect(page.getByText('The moon pulls').first()).toBeVisible();
    // The switch stays under the thumb.
    await expect.poll(() => sides(page).boundingBox()).toEqual(before);
    await expect(page.getByRole('searchbox')).toHaveCount(0);

    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/\/home$/);
    await shelf.click();
    await expect(page).toHaveURL(/\/highlights$/);
    await sides(page).getByRole('link', { name: 'Collections' }).click();
    await expect(page).toHaveURL(/\/shelf$/);
    await places(page).getByRole('link', { name: 'Home' }).click();
    await shelf.click();
    await expect(page).toHaveURL(/\/shelf$/);
  });

  test('offline, full search goes on with what is here', async ({ authedPage: page, testUser }) => {
    await enableSearchFor(testUser);
    await seedMarked(testUser);
    await page.goto('/saved');
    await expect(page.getByText('How Tides Work')).toBeVisible();
    await openSearch(page);
    await expect(page.getByRole('radio', { name: 'Read' })).toHaveCount(0);
    await page.context().setOffline(true);
    await expect(overlay(page)).toContainText('You’re offline');
    await field(page).fill('estuaries');
    await expect(page.locator('.hit-open')).toContainText(['How Tides Work']);
    // Connected again while search is closed, the same words are asked of the server.
    await overlay(page).getByRole('button', { name: 'Back to Queue' }).click();
    const asked = page.waitForRequest(/\/api\/search\?.*estuaries/);
    await page.context().setOffline(false);
    await openSearch(page);
    await expect(page.getByRole('radio', { name: 'Read' })).toBeVisible();
    await asked;
    await disableSearch();
  });

  test('a collection is found by its name', async ({ authedPage: page, testUser }) => {
    await seedShelfCollection(testUser, { id: 'ocean', name: 'Oceanography', position: 0 });
    await page.goto('/home');
    await expect(places(page)).toBeVisible();
    await openSearch(page);
    await field(page).fill('ocean');
    await overlay(page).getByRole('link', { name: 'Oceanography' }).click();
    await expect(page).toHaveURL(/\/shelf\?collection=ocean$/);
    await expect(overlay(page)).toHaveCount(0);
  });

  test('what arrives while it is open keeps what was already listed', async ({
    authedPage: page,
    testUser,
  }) => {
    for (let i = 0; i < 25; i++) {
      await seedSavedArticle(testUser, { url: `https://look.example/${i}`, title: `Essay ${i}` });
    }
    await page.goto('/saved');
    await expect(page.getByText('Essay 24', { exact: true })).toBeVisible();
    await openSearch(page);
    await field(page).fill('essay');
    const hits = page.locator('.hit-open');
    await expect(hits).toHaveCount(20);
    await page.getByRole('button', { name: 'More results' }).click();
    await expect(hits).toHaveCount(25);
    await seedSavedArticle(testUser, { url: 'https://look.example/late', title: 'Essay late' });
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(2000);
    expect(await hits.count()).toBeGreaterThanOrEqual(25);
  });
});

test.describe('on a computer', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Search is last in the bar, and the sides of the Shelf are beside its name', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedMarked(testUser);
    await page.goto('/shelf');
    await expect(places(page).getByRole('link')).toHaveText([/Home/, /Feeds/, /Queue/, /Shelf/]);
    // With its tools there, which the bar is as tall as.
    await expect(page.getByPlaceholder('Title or author')).toBeVisible();
    const before = (await sides(page).boundingBox())!;
    await sides(page).getByRole('link', { name: 'Highlights' }).click();
    await expect(page).toHaveURL(/\/highlights$/);
    await expect.poll(async () => (await sides(page).boundingBox())!).toEqual(before);

    await places(page).getByRole('button', { name: 'Search' }).click();
    await page
      .getByRole('region', { name: 'Look around' })
      .getByRole('link', { name: 'Discover' })
      .click();
    await expect(page).toHaveURL(/\/discover$/);
    await expect(overlay(page)).toHaveCount(0);
  });
});
