import { expect } from '@playwright/test';
import { test } from './fixtures';
import type { Page } from '@playwright/test';

// The Queue says where the saves live, and opens the backing picker in place.
// The backing itself is stubbed on GET /api/settings: a real one would make
// GET /api/saved read through a Semble collection this stack doesn't have.

const URI = 'at://did:plc:test/network.cosmik.collection/3queuebacking';

async function stubBacking(page: Page, backed: boolean) {
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const json = await res.json();
    json.backing = backed ? { provider: 'semble', collectionUri: URI } : { provider: 'skyreader' };
    json.lastSuccessfulBackingPoll = backed ? Date.now() - 4 * 60_000 : null;
    await route.fulfill({ response: res, json });
  });
  await page.route('**/api/integrations/status', (route) =>
    route.fulfill({ json: { scopeStatus: { semble: true, margin: true } } })
  );
  await page.route('**/api/integrations/semble/collections', (route) =>
    route.fulfill({ json: { collections: [{ uri: URI, name: 'Reading queue' }] } })
  );
}

test.describe('Queue backing line', () => {
  test('says the Queue is private, and opens the picker', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    await page.goto('/saved');

    const line = page.locator('.queue-backing');
    await expect(line).toContainText('Private');
    await line.getByRole('button', { name: /Change where your Queue lives/ }).click();

    const dialog = page.getByRole('dialog', { name: 'Where your Queue lives' });
    await expect(dialog).toBeVisible();
    // The private choice is the Atmospheric backup, with how it stands: this
    // test session never granted the space, so it asks.
    await expect(dialog.getByRole('button', { name: /^Private Atmospheric backup/ })).toBeVisible();
    await expect(dialog).toContainText('Skyreader needs your permission to keep this backup.');
    await dialog.getByRole('button', { name: /^Semble/ }).click();
    await expect(dialog.getByText('This publishes all of your saves.')).toBeVisible();
  });

  test('names the linked collection and when it synced', async ({ authedPage: page }) => {
    await stubBacking(page, true);
    await page.goto('/saved');

    const line = page.locator('.queue-backing');
    await expect(line).toContainText('Linked to Semble · Reading queue');
    await expect(line).toContainText('Public · synced 4m ago · Change');
    await line.getByRole('button', { name: /Change/ }).click();
    await expect(page.getByRole('dialog', { name: 'Where your Queue lives' })).toContainText(
      'In Semble, public.'
    );
  });

  test('reopens the picker on return from granting a permission', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    await page.goto('/saved?backing');

    await expect(page.getByRole('dialog', { name: 'Where your Queue lives' })).toBeVisible();
    await expect(page).toHaveURL(/\/saved$/);
  });
});

test.describe('Where the Queue lives, from elsewhere', () => {
  test('Settings says where it lives and links to the picker', async ({ authedPage: page }) => {
    await stubBacking(page, true);
    await page.goto('/settings#saved');

    const panel = page.locator('#saved');
    await expect(panel).toContainText('In Semble (Reading queue), public.');
    await panel.getByRole('link', { name: 'Change in Library' }).click();
    await expect(page.getByRole('dialog', { name: 'Where your Queue lives' })).toBeVisible();
  });

  test('the Shelf lists the Queue, and where it lives', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    await page.goto('/shelf');

    const queue = page.locator('.collections').getByRole('link', { name: /Queue/ });
    await expect(queue).toHaveAttribute('title', 'Queue: Private');
    await queue.click();
    await expect(page).toHaveURL(/\/saved$/);
  });
});
