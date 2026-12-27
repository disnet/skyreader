import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

/**
 * The new desktop design, switched on in Settings: a bar of places across the
 * top, and a rail only in Feeds, for sources and channels.
 */
async function switchOn(page: Page) {
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('skyreader-preferences') ?? '{}');
    localStorage.setItem('skyreader-preferences', JSON.stringify({ ...prefs, newDesign: true }));
  });
}

const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });

test.describe('new desktop design', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('is off until it is switched on in Settings', async ({ authedPage: page }) => {
    await page.goto('/settings/reading');
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(places(page)).toHaveCount(0);

    await page.getByRole('checkbox', { name: 'Use the new desktop design' }).click();
    await expect(places(page)).toBeVisible();
    await expect(page.locator('.sidebar')).toHaveCount(0);

    await page.reload();
    await expect(places(page)).toBeVisible();
  });

  test('the bar goes to each place, and the rail is only in Feeds', async ({
    authedPage: page,
  }) => {
    await switchOn(page);
    await page.goto('/home');
    const bar = places(page);
    const rail = page.locator('.sidebar');
    await expect(bar.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await expect(rail).toHaveCount(0);

    for (const [name, path] of [
      ['Queue', '/saved'],
      ['Shelf', '/shelf'],
      ['Highlights', '/highlights'],
    ]) {
      await bar.getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(bar.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
      await expect(rail).toHaveCount(0);
    }

    await bar.getByRole('link', { name: 'Feeds' }).click();
    await expect(rail).toBeVisible();
    await expect(rail.getByRole('button', { name: 'All sources' })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Channels', exact: true })).toBeVisible();
    // What the bar has isn't listed twice.
    await expect(rail.getByRole('link', { name: 'Home' })).toHaveCount(0);

    // The card starts where the page's own controls do, beside the rail.
    const left = (sel: string) =>
      page.locator(sel).evaluate((el) => el.getBoundingClientRect().left);
    expect(await left('.shell-card')).toBe(await left('#shell-toolbar'));
  });

  test('what else the sidebar held is a click away', async ({ authedPage: page }) => {
    await switchOn(page);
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

    await account.click();
    await menu.getByRole('link', { name: 'Discover' }).click();
    await expect(page).toHaveURL(/\/discover$/);
    await expect(menu).toHaveCount(0);

    // The dialogs the rail hosts still open with no rail on the page.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('a phone-sized window keeps the phone layout', async ({ authedPage: page }) => {
    await switchOn(page);
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto('/home');
    await expect(page.locator('#app-scroll')).toBeVisible();
    await expect(places(page)).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.classList.contains('new-design'))
    ).toBe(false);
  });
});
