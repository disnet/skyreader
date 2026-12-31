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
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(cards).toHaveCount(2);

  // It went to the Shelf, where the toast leads, and it can be put back.
  await page.getByRole('status').getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(/collection=everything&show=done/);
  const finished = page.locator('.shelf-card');
  await expect(finished).toHaveText([/Owls/]);
  await expect(finished).toContainText('✓ Done');
  const shows = page.getByRole('group', { name: 'Show' });
  await expect(shows.getByRole('button')).toHaveText([/All\s*3/, /To read\s*2/, /Done\s*1/]);
  await finished.hover();
  await finished.locator('.menu-trigger').click();
  await page.getByRole('menuitem', { name: 'Put back in the Queue' }).click();
  await expect(page.getByText('Nothing done yet')).toBeVisible();
  await shows.getByRole('button', { name: /To read/ }).click();
  await expect(finished).toHaveCount(3);
});

// Not the ones to read along with, under them.
const OWN_PILE = '[aria-label="Collections"] .pile';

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
    // Put on the Shelf by hand, when that was a choice.
    if (i > 0) {
      await seedItemLabel(testUser, {
        itemKey: `https://example.com/${i}.pdf`,
        itemType: 'saved',
        label: 'kept',
        props: JSON.stringify({ kept: true }),
      });
    }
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
  const names = page.locator(`${OWN_PILE} .name`);
  await expect(names).toHaveText(['Everything', 'Birds', 'Rivers', 'Maps', 'Kept']);
  await expect(page.locator(`${OWN_PILE} .count`)).toHaveText([
    '3 saves',
    '1 save',
    'Empty',
    'Empty',
    '2 saves',
  ]);

  // By dragging: Maps to just before Birds, let go between the piles, at the line.
  const dragged = saved();
  const birds = (await pile(page, 'Birds').boundingBox())!;
  await pile(page, 'Maps').locator('.pile').hover();
  await page.mouse.down();
  await page.mouse.move(birds.x + 40, birds.y + 60, { steps: 5 });
  await page.mouse.move(birds.x + 10, birds.y + 60, { steps: 2 });
  await page.mouse.move(birds.x - 10, birds.y + 60, { steps: 2 });
  await page.mouse.up();
  await expect(names).toHaveText([/^Everything/, /Maps/, /Birds/, /Rivers/, /^Kept/]);
  await dragged;

  // And from its menu, which stays open, in hand, for another.
  const moved = saved();
  await pile(page, 'Maps').hover();
  await page.getByRole('button', { name: 'More for Maps' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move left' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move right' }).focus();
  await page.keyboard.press('Enter');
  await expect(names).toHaveText([/^Everything/, /Birds/, /Maps/, /Rivers/, /^Kept/]);
  await moved;
  await page.keyboard.press('Enter');
  await expect(names).toHaveText([/^Everything/, /Birds/, /Rivers/, /Maps/, /^Kept/]);
  await page.keyboard.press('Escape');

  // A pinned one leads.
  const pinned = saved();
  await pile(page, 'Rivers').hover();
  await page.getByRole('button', { name: 'More for Rivers' }).click();
  await page.getByRole('menuitem', { name: 'Pin to the front' }).click();
  await expect(names).toHaveText([/^Everything/, /Rivers/, /Birds/, /Maps/, /^Kept/]);
  await pinned;

  await page.reload();
  await expect(names).toHaveText([/^Everything/, /Rivers/, /Birds/, /Maps/, /^Kept/]);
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
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
  await expect(cards).toHaveCount(0);

  await pile(page, 'Kept').locator('.pile').click();
  await expect(title).toHaveText('Kept');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: 'Owls' })).toHaveCount(0);
  await cards.filter({ hasText: 'Frost' }).hover();
  await cards.filter({ hasText: 'Frost' }).locator('.menu-trigger').click();
  await page.getByRole('menuitem', { name: 'Take out of Kept' }).click();
  await expect(cards).toHaveText([/Moss/]);

  // Back where the piles were left.
  await page.locator('.up').click();
  await expect(pile(page, 'Kept')).toBeInViewport();
  await page.goBack();
  await expect(title).toHaveText('Kept');
  await page.goForward();

  await pile(page, 'Birds').locator('.pile').click();
  await expect(title).toHaveText('Birds');
  await expect(cards).toHaveCount(1);
  await expect(page).toHaveURL(/collection=3kshelfpile00/);

  // By keyboard, the focus goes along.
  await page.locator('.up').focus();
  await page.keyboard.press('Enter');
  await expect(pile(page, 'Birds').locator('.pile')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(title).toBeFocused();

  // Opened by its address, so is Everything; one that's gone is the piles.
  await page.goto('/shelf?collection=everything');
  await expect(title).toHaveText('Everything');
  await expect(cards).toHaveCount(3);
  await page.goto('/shelf?collection=3kshelfgone00');
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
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
  await expect(page.locator(OWN_PILE)).toHaveCount(0);
  await expect(page.locator('.shelf-card')).toHaveText([/Moss/]);

  await find.fill('riv');
  await expect(page.locator('.shelf-card')).toHaveCount(0);
  await page.getByRole('button', { name: /^Rivers/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Rivers');

  // Back at the piles, not at what was looked for.
  await page.locator('.up').click();
  await expect(find).toHaveValue('');
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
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
  await expect(page.locator(OWN_PILE)).toHaveCount(4);
});

test('the piles are there in a narrow window too, and what is typed goes with it', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPiles(testUser);
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto('/shelf');
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
  // Search is beside the bar there, so the Shelf has no field of its own.
  const find = page.getByRole('searchbox', { name: 'Find on your Shelf' });
  await expect(find).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await find.fill('riv');
  const found = page.getByRole('button', { name: /^Rivers/ });
  await expect(found).toBeVisible();
  await expect(page.locator(OWN_PILE)).toHaveCount(0);
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(found).toBeVisible();
  await expect(page.locator(OWN_PILE)).toHaveCount(0);
  await find.fill('');
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
});

test('the piles wait for the first load, rather than say there are none', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPiles(testUser);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/shelf/collections', async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto('/shelf');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shelf');
  // The saves are in, and still nothing is said about collections.
  await page.waitForTimeout(1500);
  await expect(page.getByRole('button', { name: 'New collection' })).toHaveCount(0);
  await expect(page.locator('.shelf-card')).toHaveCount(0);
  answer();
  await expect(page.locator(OWN_PILE)).toHaveCount(5);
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
  await expect(page.locator(OWN_PILE)).toHaveCount(0);
  await page.getByRole('button', { name: 'New collection' }).click();
  await page.getByPlaceholder('Collection name').fill('Birds');
  // Twice is once.
  let made = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/shelf/collections')) made++;
  });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Birds');
  await page.locator('.up').click();
  await expect(page.locator(`${OWN_PILE} .name`)).toHaveText(['Everything', 'Birds']);
  expect(made).toBe(1);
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
  await cards.nth(0).getByRole('button', { name: 'Show more' }).click();
  await expect(cards.nth(0).getByRole('button', { name: 'Show less' })).toBeVisible();
  expect(await lefts()).toEqual(before);

  // Less room, fewer columns.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => new Set(await lefts()).size).toBe(3);
  await page.setViewportSize({ width: 1001, height: 900 });
  await expect.poll(async () => new Set(await lefts()).size).toBe(2);
});

test('Escape closes the Queue’s menu and keeps what is selected', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, { url: 'https://example.com/a', title: 'Owls' });
  await page.goto('/saved');
  await expect(page.locator('.bookmark-card')).toHaveCount(1);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: /^Sorted / }).click();
  await expect(page.getByRole('group', { name: 'Sort', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Sort', exact: true })).toHaveCount(0);
  await expect(page.locator('.page-title').getByRole('button', { name: 'Cancel' })).toBeVisible();
});
