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

const pile = (page: Page, name: string) =>
  page.locator('.piles li').filter({ has: page.locator('.name', { hasText: name }) });

async function seedPiles(testUser: Parameters<typeof seedSavedArticle>[0]) {
  const keys: string[] = [];
  for (const [i, title] of ['Owls', 'Moss', 'Frost'].entries()) {
    keys.push(
      await seedSavedArticle(testUser, {
        url: `https://example.com/${i}.pdf`,
        title,
        contentType: 'pdf',
        savedAt: Date.now() - i * 1000,
      })
    );
  }
  for (const [i, name] of ['Birds', 'Rivers', 'Maps'].entries()) {
    await seedShelfCollection(testUser, {
      id: `3kshelfpile0${i}`,
      name,
      position: i,
      items: i === 0 ? [keys[0]] : [],
    });
  }
}

test('collections are piles, in an order the reader sets', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPiles(testUser);
  const saved = () =>
    page.waitForResponse(
      (res) => res.url().includes('/api/shelf') && res.request().method() !== 'GET' && res.ok()
    );
  await page.goto('/shelf');
  await onTheGround(page);
  const names = page.locator('.pile .name');
  await expect(names).toHaveText(['Everything', 'Birds', 'Rivers', 'Maps', 'Not in a collection']);
  await expect(page.locator('.pile .count')).toHaveText([
    '3 pieces',
    '1 piece',
    'Empty',
    'Empty',
    '2 pieces',
  ]);

  // By dragging: Maps to just before Birds.
  const dragged = saved();
  await pile(page, 'Maps')
    .locator('.pile')
    .dragTo(pile(page, 'Birds').locator('.pile'), { targetPosition: { x: 10, y: 60 } });
  await expect(names).toHaveText([/^Everything/, /Maps/, /Birds/, /Rivers/, /^Not in/]);
  await dragged;

  // And from its menu, which stays open for another.
  const moved = saved();
  await pile(page, 'Maps').hover();
  await page.getByRole('button', { name: 'More for Maps' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move left' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move right' }).click();
  await expect(names).toHaveText([/^Everything/, /Birds/, /Maps/, /Rivers/, /^Not in/]);
  await expect(page.getByRole('menuitem', { name: 'Move left' })).toBeEnabled();
  await moved;
  await page.keyboard.press('Escape');

  // A pinned one leads.
  const pinned = saved();
  await pile(page, 'Rivers').hover();
  await page.getByRole('button', { name: 'More for Rivers' }).click();
  await page.getByRole('menuitem', { name: 'Pin to the front' }).click();
  await expect(names).toHaveText([/^Everything/, /Rivers/, /Birds/, /Maps/, /^Not in/]);
  await pinned;

  await page.reload();
  await expect(names).toHaveText([/^Everything/, /Rivers/, /Birds/, /Maps/, /^Not in/]);
});

test('a pile opens into its pieces, and Shelf goes back', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPiles(testUser);
  // Short enough that the piles scroll.
  await page.setViewportSize({ width: 1001, height: 420 });
  await page.goto('/shelf');
  const cards = page.locator('.shelf-card');
  const title = page.getByRole('heading', { level: 1 });
  await expect(page.locator('.pile')).toHaveCount(5);
  await expect(cards).toHaveCount(0);

  await pile(page, 'Not in a collection').locator('.pile').click();
  await expect(title).toHaveText('Not in a collection');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: 'Owls' })).toHaveCount(0);

  // Back where the piles were left.
  await page.locator('.up').click();
  await expect(pile(page, 'Not in a collection')).toBeInViewport();
  await page.goBack();
  await expect(title).toHaveText('Not in a collection');
  await page.goForward();

  await pile(page, 'Birds').locator('.pile').click();
  await expect(title).toHaveText('Birds');
  await expect(cards).toHaveCount(1);
  await expect(page).toHaveURL(/collection=3kshelfpile00/);

  // Opened by its address, so is Everything; one that's gone is the piles.
  await page.goto('/shelf?collection=everything');
  await expect(title).toHaveText('Everything');
  await expect(cards).toHaveCount(3);
  await page.goto('/shelf?collection=3kshelfgone00');
  await expect(page.locator('.pile')).toHaveCount(5);
  await expect(page).toHaveURL(/\/shelf$/);
});

test('Find on the Shelf looks through collections and pieces', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPiles(testUser);
  await page.goto('/shelf');
  const find = page.getByRole('searchbox', { name: 'Find on your Shelf' });
  await find.fill('mo');
  await expect(page.locator('.pile')).toHaveCount(0);
  await expect(page.locator('.shelf-card')).toHaveText([/Moss/]);

  await find.fill('riv');
  await expect(page.locator('.shelf-card')).toHaveCount(0);
  await page.getByRole('button', { name: /^Rivers/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Rivers');

  // Back at the piles, not at what was looked for.
  await page.locator('.up').click();
  await expect(find).toHaveValue('');
  await expect(page.locator('.pile')).toHaveCount(5);
});

test('a pile’s menu edits and deletes its collection', async ({ authedPage: page, testUser }) => {
  await seedPiles(testUser);
  await page.goto('/shelf');
  await pile(page, 'Birds').hover();
  await page.getByRole('button', { name: 'More for Birds' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const name = page.getByRole('textbox', { name: 'Collection name' });
  await expect(name).toHaveValue('Birds');
  await name.fill('Birds of prey');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Birds of prey');

  await page.locator('.up').click();
  let asked = '';
  page.once('dialog', (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await pile(page, 'Rivers').hover();
  await page.getByRole('button', { name: 'More for Rivers' }).click();
  await page.getByRole('menuitem', { name: 'Delete collection' }).click();
  await expect(pile(page, 'Rivers')).toHaveCount(0);
  expect(asked).toContain('“Rivers”');
  await expect(page.locator('.pile')).toHaveCount(4);
});

test('with no collections yet, the Shelf is what’s on it', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://example.com/a.pdf',
    title: 'Owls',
    contentType: 'pdf',
  });
  await page.goto('/shelf');
  await expect(page.locator('.shelf-card')).toHaveCount(1);
  await expect(page.locator('.pile')).toHaveCount(0);
  await page.getByRole('button', { name: 'New collection' }).click();
  await page.getByPlaceholder('Collection name').fill('Birds');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Birds');
  await page.locator('.up').click();
  await expect(page.locator('.pile .name')).toHaveText([
    'Everything',
    'Birds',
    'Not in a collection',
  ]);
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
  await page.getByRole('button', { name: /^Showing / }).click();
  await expect(page.getByRole('group', { name: 'Show', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Show', exact: true })).toHaveCount(0);
  await expect(page.locator('.page-title').getByRole('button', { name: 'Done' })).toBeVisible();
});
