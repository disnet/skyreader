import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedFeedsVisit,
  seedShareDraft,
  seedSubscription,
} from './seed';

/**
 * The new desktop design: a bar of places across the top, and no rail.
 */
async function setPreferences(page: Page, more: Record<string, unknown>) {
  await page.addInitScript((more) => {
    const prefs = JSON.parse(localStorage.getItem('skyreader-preferences') ?? '{}');
    localStorage.setItem('skyreader-preferences', JSON.stringify({ ...prefs, ...more }));
  }, more);
}

const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });

test.describe('new desktop design', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('turns off in Settings, and stays off', async ({ authedPage: page }) => {
    await page.goto('/settings/reading');
    await expect(places(page)).toBeVisible();
    await expect(page.locator('.sidebar')).toBeHidden();

    await page.getByRole('checkbox', { name: 'Use the new design' }).click();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(places(page)).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(places(page)).toHaveCount(0);
  });

  test('the bar goes to each place, and no place has a rail', async ({ authedPage: page }) => {
    await page.goto('/home');
    const bar = places(page);
    const rail = page.locator('.sidebar');
    await expect(bar.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await expect(rail).toBeHidden();

    for (const [name, path] of [
      ['Queue', '/saved'],
      ['Shelf', '/shelf'],
    ]) {
      await bar.getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(bar.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
      await expect(rail).toBeHidden();
    }

    await bar.getByRole('link', { name: 'Feeds' }).click();
    await expect(page).toHaveURL(/\/feeds$/);
    await expect(page.getByRole('link', { name: 'All sources' })).toBeVisible();
    await expect(rail).toBeHidden();
  });

  test('each page opens with its name, and there is no switcher', async ({ authedPage: page }) => {
    for (const [path, name] of [
      ['/feeds', 'Feeds'],
      ['/saved', 'Queue'],
      ['/shelf', 'Shelf'],
      ['/highlights', 'Shelf'],
      ['/settings', 'Settings'],
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    }
    await page.context().setOffline(true);
    await expect(page.locator('.page-title')).toContainText('Offline');
    await page.context().setOffline(false);
    await page.keyboard.press('g');
    await expect(page.getByPlaceholder('Quick switch...')).toHaveCount(0);
    await expect(page.locator('.nav-dropdown')).toHaveCount(0);
  });

  test('what else the sidebar held is a click away', async ({ authedPage: page }) => {
    await page.goto('/home');

    const account = page.getByRole('button', { name: 'Account and more' });
    const menu = page.getByRole('navigation', { name: 'Account and more' });
    await account.click();
    for (const name of ['Discover', 'Manage Sources', 'Settings', 'Feedback']) {
      await expect(menu.getByRole('link', { name })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(account).toBeFocused();

    // Wherever the focus went, and however the page changes under it.
    await account.click();
    await menu.locator('.handle').click();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await account.click();
    await page.keyboard.press('g');
    await page.keyboard.press('q');
    await expect(page).toHaveURL(/\/saved$/);
    await expect(menu).toHaveCount(0);

    await account.click();
    await menu.getByRole('link', { name: 'Discover' }).click();
    await expect(page).toHaveURL(/\/discover$/);
    await expect(menu).toHaveCount(0);

    // The dialogs the rail hosts still open with no rail on the page.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  for (const [counts, width] of [
    [true, 1440],
    [false, 1440],
    [true, 390],
  ] as const) {
    test(`the dot on Feeds goes once it is visited, counts ${counts ? 'on' : 'off'}, ${width}px`, async ({
      authedPage: page,
      testUser,
    }) => {
      const feedUrl = `https://new-design-${testUser.did.replace(/\W/g, '-')}.test/feed.xml`;
      await seedSubscription(testUser, { feedUrl, title: 'A blog' });
      await seedFeedItems(feedUrl, [{ guid: `${feedUrl}/1`, title: 'Just in' }]);
      await seedFeedsVisit(testUser, Date.now() - 2 * 3_600_000);
      await page.setViewportSize({ width, height: 900 });
      try {
        await setPreferences(page, { unreadCounts: counts });
        await page.goto('/home');
        const dot = places(page).getByRole('img', { name: 'New since your last visit' });
        await expect(dot).toBeVisible();
        await places(page).getByRole('link', { name: 'Feeds' }).click();
        await expect(page.getByText('Just in').first()).toBeVisible();
        await expect(dot).toHaveCount(0);
        await places(page).getByRole('link', { name: 'Shelf' }).click();
        await expect(page).toHaveURL(/\/shelf$/);
        await expect(dot).toHaveCount(0);
      } finally {
        await cleanupFeedItems(feedUrl);
      }
    });
  }

  test('in a phone-sized window the places go to the foot of the page', async ({
    authedPage: page,
  }) => {
    await page.goto('/home');
    const foot = page.locator('.mobile-bottom-bar');
    await expect(places(page)).toBeVisible();
    await expect(foot).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(foot.getByRole('navigation', { name: 'Places' })).toBeVisible();
    await expect(places(page)).toHaveCount(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(foot).toHaveCount(0);
    await expect(places(page)).toBeVisible();
  });
});

test.describe("a page's name stands over its column", () => {
  const PAGES: [string, string][] = [
    ['/linkblog', '.masthead'],
    ['/discover', '.discovery-toolbar'],
    ['/sources', '.sources-toolbar'],
    ['/settings', '.section-nav'],
    ['/feedback', '.intro'],
  ];

  for (const width of [1440, 900, 390]) {
    test(`at ${width}px`, async ({ authedPage: page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, first] of PAGES) {
        await page.goto(path);
        const name = await page.getByRole('heading', { level: 1 }).first().boundingBox();
        const column = await page.locator(first).boundingBox();
        expect(Math.abs(name!.x - column!.x), path).toBeLessThanOrEqual(1);
      }
    });
  }

  test("the linkblog's posts too, on a phone and a tablet held upright", async ({
    authedPage: page,
    testUser,
  }) => {
    await seedShareDraft(testUser, {
      articleUrl: 'https://example.com/a',
      articleTitle: 'A piece worth linking',
      text: 'A thought.',
    });
    for (const width of [390, 820]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/linkblog');
      const post = await page.locator('article.entry').boundingBox();
      for (const place of [page.getByRole('heading', { level: 1 }), page.locator('.masthead')]) {
        const box = await place.boundingBox();
        expect(Math.abs(box!.x - post!.x), `${width}px`).toBeLessThanOrEqual(1);
      }
    }
  });

  test('a section of Settings open on its own has the way back in its place', async ({
    authedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/settings/reading');
    await expect(page.getByRole('heading', { level: 2, name: 'Reading' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeHidden();
    await page.context().setOffline(true);
    await expect(page.locator('.offline-here')).toContainText('Offline');
    await expect(page.locator('.offline-here')).toBeVisible();
    await page.context().setOffline(false);
    await page.getByRole('main').getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  });
});
