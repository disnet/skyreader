import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle, seedShelfCollection } from './seed';

/** The Queue, the Shelf and Highlights in the new desktop design. */
const DAY = 24 * 60 * 60 * 1000;

test.use({ viewport: { width: 1440, height: 900 } });

const onTheGround = (page: Page) =>
  expect(page.locator('.shell-page')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

test('the Queue is cards, each day named over its first', async ({
  authedPage: page,
  testUser,
}) => {
  for (const [i, title] of ['Owls', 'Moss', 'Frost'].entries()) {
    await seedSavedArticle(testUser, {
      url: `https://example.com/${i}`,
      title,
      description: `The first words of ${title}.`,
      savedAt: Date.now() - (i === 2 ? 3 * DAY : i * 1000),
    });
  }
  await page.goto('/saved');
  const cards = page.locator('.bookmark-card');
  await expect(cards).toHaveCount(3);
  await onTheGround(page);
  await expect(page.locator('.age')).toHaveText(['Today', '3 days ago']);
  await expect(page.getByText('The first words of Owls.')).toBeVisible();
  // The bar says Queue or Shelf.
  await expect(page.getByRole('navigation', { name: 'Library' })).toHaveCount(0);

  const [a, b, c] = await Promise.all([0, 1, 2].map((i) => cards.nth(i).boundingBox()));
  expect(a!.y).toBe(b!.y);
  expect(b!.y).toBe(c!.y);

  await cards.nth(1).click();
  await expect(page).toHaveURL(/read=/);
  await page.keyboard.press('Escape');
  await expect(cards).toHaveCount(3);

  await cards.nth(0).hover();
  await cards.nth(0).getByRole('button').first().click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(cards).toHaveCount(2);
});

test('collections are piles, in an order the reader sets', async ({
  authedPage: page,
  testUser,
}) => {
  const rkey = await seedSavedArticle(testUser, { url: 'https://example.com/a', title: 'Owls' });
  for (const [i, name] of ['Birds', 'Rivers', 'Maps'].entries()) {
    await seedShelfCollection(testUser, {
      id: `3kshelfpile${i}${testUser.did.slice(-1)}`,
      name,
      position: i,
      items: i === 0 ? [rkey] : [],
    });
  }
  await page.goto('/shelf');
  await onTheGround(page);
  const names = page.locator('.pile .name');
  await expect(names).toHaveText(['Birds', 'Rivers', 'Maps']);
  await expect(page.locator('.pile').first()).toContainText('1 piece');

  await page.getByRole('button', { name: 'All 3' }).click();
  const list = page.getByRole('dialog', { name: 'Collections' });
  const row = (name: string) => list.getByRole('listitem').filter({ hasText: name });

  // By dragging: Maps to the top.
  const from = (await row('Maps').boundingBox())!;
  const to = (await row('Birds').boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y - 10, { steps: 4 });
  await page.mouse.move(from.x + 60, to.y + 2, { steps: 6 });
  await page.mouse.up();
  await expect(names).toHaveText(['Maps', 'Birds', 'Rivers']);

  // And from the keyboard, which keeps its place.
  await page.waitForLoadState('networkidle');
  const saved = page.waitForResponse(
    (res) => res.url().includes('/api/shelf') && res.request().method() === 'PUT' && res.ok()
  );
  await row('Maps').getByRole('button').first().focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(names).toHaveText(['Birds', 'Maps', 'Rivers']);
  await expect(row('Maps').getByRole('button').first()).toBeFocused();
  await saved;

  await page.reload();
  await expect(names).toHaveText(['Birds', 'Maps', 'Rivers']);

  // A pinned one leads, as it does in the list.
  await page.getByRole('button', { name: 'All 3' }).click();
  await row('Rivers').hover();
  await row('Rivers').getByRole('button', { name: 'Pin Rivers' }).click();
  await expect(names).toHaveText(['Rivers', 'Birds', 'Maps']);
  await page.keyboard.press('Escape');
  await page.locator('.pile').nth(1).click();
  await expect(page.getByRole('heading', { name: 'Birds' })).toBeVisible();
});

test.describe('by touch', () => {
  test.use({ hasTouch: true });

  test('holding a collection offers to move it', async ({ authedPage: page, testUser }) => {
    for (const [i, name] of ['Birds', 'Rivers'].entries()) {
      await seedShelfCollection(testUser, { id: `3kshelfhold0${i}`, name, position: i });
    }
    await page.goto('/shelf');
    await page.getByRole('button', { name: 'All 2' }).click();
    const rivers = page.getByRole('listitem').filter({ hasText: 'Rivers' }).locator('.item-main');
    const box = (await rivers.boundingBox())!;
    const touches = [{ identifier: 0, clientX: box.x + 60, clientY: box.y + 10 }];
    await rivers.dispatchEvent('touchstart', { touches, changedTouches: touches });
    await page.getByRole('menuitem', { name: 'Move up' }).click();
    await expect(page.locator('.pile .name')).toHaveText(['Rivers', 'Birds']);
  });
});

test('highlights lie in columns that hold when one opens', async ({
  authedPage: page,
  testUser,
}) => {
  const long = 'We remember what we argue with, and forget what we agreed to. '.repeat(12);
  for (let i = 0; i < 6; i++) {
    const guid = `ground-${i}`;
    await seedSavedArticle(testUser, {
      url: `https://example.com/${guid}`,
      title: `Piece ${i}`,
      itemGuid: guid,
      source: 'feed',
    });
    await seedItemLabel(testUser, {
      itemKey: guid,
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: `h-${i}`,
            selector: { type: 'TextQuoteSelector', exact: long },
            createdAt: Date.now() - i * DAY,
          },
        ],
      }),
    });
  }
  await page.goto('/highlights');
  await onTheGround(page);
  const cards = page.locator('.source-card');
  await expect(cards).toHaveCount(6);
  const lefts = () =>
    cards.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  await expect.poll(async () => new Set(await lefts()).size).toBeGreaterThan(1);

  const before = await lefts();
  await cards.nth(0).locator('.quote-btn').click();
  await expect(cards.nth(0).locator('.row-details')).toBeVisible();
  expect(await lefts()).toEqual(before);

  // Room for one column: they all take it.
  await page.setViewportSize({ width: 1001, height: 900 });
  await expect.poll(async () => new Set(await lefts()).size).toBe(1);
});

test('Escape closes the Queue’s menu and keeps what is selected', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, { url: 'https://example.com/a', title: 'Owls' });
  await page.goto('/saved');
  await expect(page.locator('.bookmark-card')).toHaveCount(1);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.locator('.page-title').getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: 'Refresh' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Refresh' })).toHaveCount(0);
  await expect(page.locator('.page-title').getByRole('button', { name: 'Done' })).toBeVisible();
});
