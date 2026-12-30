import { expect } from '@playwright/test';
import { test } from './fixtures';
import { seedShelfCollection } from './seed';
import type { Page } from '@playwright/test';

// The Queue and the Shelf's Everything link every save to a Semble or Margin
// collection, with the controls a Shelf collection has for its own link.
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
  await page.route('**/api/integrations/margin/collections', (route) =>
    route.fulfill({ json: { collections: [] } })
  );
}

// The app rereads its settings when it likes; a stub still fetching them as a test
// ends would fail it.
test.afterEach(({ authedPage: page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('Queue backing line', () => {
  test('offers to link the saves, as a collection does', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    await page.goto('/saved');

    const line = page.locator('.queue-backing');
    await expect(line).not.toContainText('Private');
    await expect(line).toContainText('Keeps your saves in a public collection there');
    await line.getByRole('button', { name: 'Link to Semble or Margin' }).click();

    const dialog = page.getByRole('dialog', { name: 'Link to Semble or Margin' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('“Skyreader Queue”');
    await expect(dialog.getByRole('combobox', { name: 'Make the new collection in' })).toHaveValue(
      'semble'
    );
    await expect(dialog).toContainText(
      'This will make your saves public on your Atmosphere account.'
    );
    await expect(dialog.getByRole('button', { name: 'Link collection' })).toBeEnabled();
  });

  test('holds its place on a phone while it loads', async ({ authedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // The Shelf's Everything shows the line on a phone; the Queue has it in a menu.
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    await stubBacking(page, false);
    await page.route('**/api/settings', async (route) => {
      await asked;
      await route.fallback();
    });
    await page.goto('/shelf?collection=everything');

    const height = () => page.locator('.queue-backing').evaluate((line) => line.clientHeight);
    const waiting = page.locator('[aria-hidden="true"] > .queue-backing');
    await expect(waiting).toBeAttached({ timeout: 15_000 });
    const before = await height();
    answer();
    await expect(waiting).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Link to Semble or Margin' })).toBeVisible();
    expect(await height()).toBe(before);
  });

  test('linking turns the backing on and copies the saves in', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    let linked = false;
    // Routes added later go first: once enabled, settings say it's linked.
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() !== 'GET' || !linked) return route.fallback();
      const res = await route.fetch();
      const json = await res.json();
      json.backing = { provider: 'semble', collectionUri: URI };
      json.lastSuccessfulBackingPoll = null;
      await route.fulfill({ response: res, json });
    });
    const actions: string[] = [];
    await page.route('**/api/saved/backing', async (route) => {
      const body = route.request().postDataJSON() as { action: string };
      actions.push(body.action);
      if (body.action === 'enable') linked = true;
      if (body.action === 'enable')
        return route.fulfill({ json: { backing: { provider: 'semble', collectionUri: URI } } });
      return route.fulfill({
        json: {
          copy: { pending: 12, resumesAt: null, stalled: false, paused: false },
          uncopied: 0,
        },
      });
    });
    await page.goto('/saved');

    await page
      .locator('.queue-backing')
      .getByRole('button', { name: 'Link to Semble or Margin' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Link to Semble or Margin' });
    await dialog.getByRole('button', { name: 'Link collection' }).click();
    await expect(dialog).toBeHidden();

    const line = page.locator('.queue-backing');
    await expect(line).toContainText('Linked to Semble');
    await expect(line).toContainText('Copying 12 saves in.');
    await expect(line.getByRole('button', { name: 'Pause' })).toBeVisible();
    expect(actions.slice(0, 2)).toEqual(['enable', 'copyLibrary']);
  });

  test('says where it links, and when it synced', async ({ authedPage: page }) => {
    await stubBacking(page, true);
    await page.route('**/api/saved/backing', (route) =>
      route.fulfill({ json: { copy: null, uncopied: 0 } })
    );
    await page.goto('/saved');

    const line = page.locator('.queue-backing');
    await expect(line).toContainText('Linked to Semble · Reading queue, public.');
    await expect(line).toContainText('Synced 4m ago.');
    await expect(line.getByRole('button', { name: 'Unlink' })).toBeVisible();
    await expect(line.getByRole('link', { name: 'Who’s reading along' })).toBeVisible();
  });

  test('reopens the dialog on return from granting a permission', async ({ authedPage: page }) => {
    await stubBacking(page, false);
    await page.goto('/saved?backing');

    await expect(page.getByRole('dialog', { name: 'Link to Semble or Margin' })).toBeVisible();
    await expect(page).toHaveURL(/\/saved$/);
  });
});

test.describe('Where saves live, from elsewhere', () => {
  test('Settings says where they live and links to the Library', async ({ authedPage: page }) => {
    await stubBacking(page, true);
    await page.goto('/settings#saved');

    const panel = page.locator('#saved');
    await expect(panel).toContainText('In Semble (Reading queue), public.');
    await panel.getByRole('link', { name: 'Change in the Queue' }).click();
    await expect(page.locator('.queue-backing')).toContainText('Linked to Semble');
  });

  test("the Shelf's Everything links the saves, as a collection does", async ({
    authedPage: page,
  }) => {
    await stubBacking(page, false);
    await page.goto('/shelf');

    const line = page.locator('.queue-backing');
    await line.getByRole('button', { name: 'Link to Semble or Margin' }).click();
    await expect(page.getByRole('dialog', { name: 'Link to Semble or Margin' })).toBeVisible();
  });

  test("an opened collection doesn't offer to link all saves", async ({
    authedPage: page,
    testUser,
  }) => {
    await stubBacking(page, false);
    await seedShelfCollection(testUser, {
      id: '3queuebackcol1',
      name: 'Reading list',
      position: 1,
    });
    await page.goto('/shelf?collection=everything');
    // Loaded and shown on Everything first, so its absence below means something.
    const line = page.locator('.queue-backing');
    await expect(line).toBeVisible({ timeout: 15_000 });

    await page.locator('.up').click();
    await expect(line).toHaveCount(0);
    await page.getByRole('link', { name: /^Reading list/ }).click();
    await expect(page.getByRole('heading', { name: 'Reading list' })).toBeVisible();
    await expect(line).toHaveCount(0);
  });

  test('a grant back to the Shelf reopens the dialog once, not on every visit to Everything', async ({
    authedPage: page,
    testUser,
  }) => {
    await stubBacking(page, false);
    await seedShelfCollection(testUser, { id: '3queuebackcol2', name: 'Papers', position: 1 });
    await page.goto('/shelf?collection=everything&backing');
    const dialog = page.getByRole('dialog', { name: 'Link to Semble or Margin' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/shelf\?collection=everything$/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.locator('.up').click();
    await page.getByRole('link', { name: /^Papers/ }).click();
    await expect(page).toHaveURL(/collection=3queuebackcol2/);
    expect(page.url()).not.toContain('backing');
    await page.locator('.up').click();
    await page.getByRole('link', { name: /^Everything/ }).click();
    await expect(page.locator('.queue-backing')).toBeVisible();
    await expect(dialog).toBeHidden();
  });
});
