import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { cleanupFeedItems, seedFeedItems, seedFeedsVisit, seedSubscription } from './seed';

/**
 * The new desktop design: a bar of places across the top, and a rail only in Feeds, for sources and channels.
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

  test('is what a reader gets, until they go back in Settings', async ({ authedPage: page }) => {
    await page.goto('/settings/reading');
    await expect(places(page)).toBeVisible();
    await expect(page.locator('.sidebar')).toBeHidden();

    await page.getByRole('checkbox', { name: 'Use the new desktop design' }).click();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(places(page)).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(places(page)).toHaveCount(0);
  });

  test('the bar goes to each place, and the rail is only in Feeds', async ({
    authedPage: page,
  }) => {
    await page.goto('/home');
    const bar = places(page);
    const rail = page.locator('.sidebar');
    await expect(bar.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await expect(rail).toBeHidden();

    for (const [name, path] of [
      ['Queue', '/saved'],
      ['Shelf', '/shelf'],
      ['Highlights', '/highlights'],
    ]) {
      await bar.getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(bar.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
      await expect(rail).toBeHidden();
    }

    await bar.getByRole('link', { name: 'Feeds' }).click();
    await expect(rail).toBeVisible();
    await expect(rail.getByRole('button', { name: 'All sources' })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Channels', exact: true })).toBeVisible();
    // What the bar has isn't listed twice.
    await expect(rail.getByRole('link', { name: 'Home' })).toHaveCount(0);
  });

  test('each page opens with its name, and there is no switcher', async ({ authedPage: page }) => {
    for (const [path, name] of [
      ['/feeds', 'Feeds'],
      ['/saved', 'Queue'],
      ['/shelf', 'Shelf'],
      ['/highlights', 'Highlights'],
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

  test('a wide rail leaves the page its name and its menus', async ({ authedPage: page }) => {
    await page.setViewportSize({ width: 1101, height: 800 });
    await page.goto('/feeds');
    await page.getByRole('separator', { name: 'Resize sidebar' }).focus();
    await page.keyboard.press('End');
    const name = page.getByRole('heading', { level: 1, name: 'Feeds' });
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole('button', { name: /^Showing / }).click();
    const menu = (await page.getByRole('dialog', { name: 'Filter' }).boundingBox())!;
    const pane = (await page.locator('#app-scroll').boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(pane.x);
  });

  test('what else the sidebar held is a click away', async ({ authedPage: page }) => {
    await page.goto('/home');

    const account = page.getByRole('button', { name: 'Account and more' });
    const menu = page.getByRole('navigation', { name: 'Account and more' });
    await account.click();
    for (const name of ['Rooms', 'Discover', 'Manage Sources', 'Settings', 'Feedback']) {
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
    await page.keyboard.press('2');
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

  for (const counts of [true, false]) {
    test(`the dot on Feeds goes once it is visited, counts ${counts ? 'on' : 'off'}`, async ({
      authedPage: page,
      testUser,
    }) => {
      const feedUrl = `https://new-design-${testUser.did.replace(/\W/g, '-')}.test/feed.xml`;
      await seedSubscription(testUser, { feedUrl, title: 'A blog' });
      await seedFeedItems(feedUrl, [{ guid: `${feedUrl}/1`, title: 'Just in' }]);
      await seedFeedsVisit(testUser, Date.now() - 2 * 3_600_000);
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

  test('a phone-sized window keeps the phone layout', async ({ authedPage: page }) => {
    await page.goto('/home');
    await expect(places(page)).toBeVisible();
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(places(page)).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.classList.contains('new-design'))
    ).toBe(false);
  });
});
